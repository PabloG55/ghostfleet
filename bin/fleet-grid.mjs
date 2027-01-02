#!/usr/bin/env node
// fleet-grid.mjs — the ghostfleet card grid.
//
// Invoked by bin/ghostfleet inside a zellij pane as:
//     node fleet-grid.mjs <tmux-socket> <tmux-conf> [--plain|--json]
// stdin is the tty (for keys); the TUI is drawn to /dev/tty; the CHOSEN action
// is printed to stdout (captured by the loop). Choices:
//     attach\x1f<session>   → loop runs `tmux attach -t <session>`
//     new\x1f<cwd>          → loop creates + attaches a new session in <cwd>
//     (empty)               → quit to shell
//
// The two non-interactive modes read the same data and draw nothing: --plain prints a
// table for a human at a terminal, --json the same values untruncated as the wire format
// the phone renders from (docs/mobile.md §4). The socket is POSITIONAL in both.
//
// Data per card is joined from three sources:
//   1. tmux list-sessions on <socket>  → the sessions that exist (name, cwd, attached)
//   2. ~/.claude/fleet/*.json          → live status (working/need-you/ready/idle), matched by slot==name
//   3. tail of the transcript          → last assistant line
//
// Flicker-free: alternate screen + cursor-home redraw (never a full clear).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import cp, { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { modState, modLimitAt } from '../lib/mod-status.mjs';
import * as J from '../lib/jarvis.mjs';
import * as X from '../lib/experimental.mjs';
import { keyReader } from '../lib/keys.mjs';
import { budgetFile, budgetIgnored } from '../lib/projects.mjs';
import { matchIndices, stepMatch, matchSpan } from '../lib/grid-search.mjs';
import { readLimit, limitFields, noteLimit, clearLimitNote } from '../lib/pane-limit.mjs';
import { accountLoginReason, RAN_OUT, signinRanOut } from '../lib/account-login-shape.mjs';
import { accountPane, accountPanePrivate } from '../lib/account-logins.mjs';
import { capturePanes } from '../lib/pane-capture.mjs';
import { onOrgDialog, opensOnAsk } from '../lib/org-dialog.mjs';
import { occupants } from '../lib/occupants.mjs';
import { rulesCount } from '../lib/roles.mjs';
import { settingsOf as mergeLineOf } from '../lib/merge-line.mjs';
import { schedFile, schedPending, readSched as readSchedFile } from '../lib/sched-marker.mjs';
// LOADED, NOT IMPORTED, and for the reason preview() below spells out: test/run.sh's vis35
// group runs a COPY of this file from a temp directory, where a static import of ../lib
// resolves to nothing and the whole control plane fails to load. A grid that cannot start
// is a worse bug than a lost card that is not drawn, so a missing lib means no lost cards
// and everything else as before. cf-sync stages lib/ beside bin/, so the real install has it.
let lostSessions = () => [], serverStart = () => 0, profileDirs = (own) => [own];
try { ({ lostSessions, serverStart, profileDirs } = await import(new URL('../lib/fleet-scan.mjs', import.meta.url))); } catch {}
// SINCE YOU LEFT (lib/since-you-left.mjs), loaded for the same reason: a copy of this file with no
// ../lib draws no card and everything else as before.
let SYL = null;
try { SYL = await import(new URL('../lib/since-you-left.mjs', import.meta.url)); } catch {}
// WHAT WAITS ON THE OWNER, read by the mod's own ledger.js, as fleet-serve reads it for the phone.
// Loaded for the same reason: without it the header says what it always said.
let LEDGER = null;
try { LEDGER = await import(new URL('../mods/ghostfleet/hooks/ledger.js', import.meta.url)); } catch {}
// HOW MANY CELLS A STRING TAKES, from the table the phone's pane view draws by, so there is one
// answer to it. Loaded for the same reason too: a copy with no ../web counts characters, which is
// what this file did for everything.
let cellWidth = (s) => [...s].length;
try { ({ cellWidth } = await import(new URL('../web/grid.js', import.meta.url))); } catch {}

const HOME = os.homedir();
// Everything is scoped to one Claude config dir (= one account/profile).
// THE SOCKET SAYS WHOSE FLEET THIS IS, AND THE ENV ONLY SAYS WHOSE PANE RAN US. A fleet
// session exports CLAUDE_FLEET_DIR for its OWN profile, so a grid started with another
// profile's env read that profile's fleet dir: a fleet on another profile whose server had
// died, with six sessions recorded and every conversation intact, drew "nothing running yet"
// and its lost cards were never reached. So the fleet's own project (lib/projects.mjs, the
// reader the phone's /api/grid already resolves through) decides the account, and the env
// is the answer only for a socket no project owns. Loaded, not imported, for the reason the
// fleet-scan import above is: a copy of this file run from a temp directory has no ../lib,
// and then the env is all there is — which is exactly what this did before.
let OWN = null, ALL_PROJECTS = [];
try {
  const pm = await import(new URL('../lib/projects.mjs', import.meta.url));
  OWN = pm.projectForSock(process.argv[2]); ALL_PROJECTS = pm.projects();
} catch {}
const CFG = OWN?.cfg || process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const FLEET_DIR = OWN ? path.join(OWN.cfg, 'fleet') : (process.env.CLAUDE_FLEET_DIR || path.join(CFG, 'fleet'));
// ...and everything this starts (a reopen, a stop, a spawn) is told the same account.
if (OWN) Object.assign(process.env, { CLAUDE_CONFIG_DIR: CFG, CLAUDE_FLEET_DIR: FLEET_DIR, CLAUDE_FLEET_PROFILE: OWN.profile });
const PROJECTS = path.join(CFG, 'projects');
// codex keeps its own history, in its own place, under its own env var (same name and
// default the binary uses). Nothing about it is reachable from PROJECTS above.
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const PROFILE = OWN?.profile || process.env.CLAUDE_FLEET_PROFILE || 'work';
const LOST_DIRS = profileDirs(FLEET_DIR, ALL_PROJECTS);
// TWO WIRES, TWO SEPARATORS, and conflating them cost 122 red assertions.
//
// US is OUR OWN protocol: the chosen action this file prints on stdout for the bash
// control plane to parse (`attach\x1f<session>`, see the header). It never passes
// through tmux, and \x1f is right for it — bash's `read` collapses runs of IFS
// WHITESPACE, so a tab would eat an empty field and shift every later one left, which
// is the trap CLAUDE.md opens with.
//
// TF is the separator inside a tmux `-F` format, and it MUST be a tab, because tmux
// <= 3.5 runs every byte of command output through vis(3) — utf8_strvis() with
// VIS_OCTAL|VIS_CSTYLE|VIS_NOSLASH, called from server_client_print() — which turns
// \x1f into the four literal characters `\037`. The split then finds nothing to split
// on and the WHOLE record lands in the first field: the same "leftover lands on the
// last variable, and it looks like data" failure, arriving through tmux's formatter
// instead of through `read`. tmux 3.6 stopped escaping (cmd-queue.c passes parse=1
// unconditionally) — and Ubuntu 24.04's apt tmux is 3.4 while Homebrew's is 3.7b, so
// this read as "ghostfleet is broken on Linux" when it is nothing of the kind.
//
// A TAB IS THE ONLY CHOICE, not a preference. Measured on 3.4, 3.5, 3.6 and 3.7b built
// from source, for `list-sessions -F` and `display-message -p` alike: of every byte
// below 0x20 plus 0x7f, tab is the ONLY one that comes back verbatim on all four (vis
// leaves it alone because VIS_TAB is not in that flag set). And a tab cannot appear
// INSIDE these fields — tmux sanitizes a tab in a session name to the literal `\t` on
// 3.4 and rejects the name outright on 3.7b. test/run.sh pins both halves.
//
// AND EVERY READ PASSES -u, or none of that holds. All of the above is what tmux prints to a
// UTF-8 client. A client that is not inside tmux and finds no UTF-8 in LC_ALL, LC_CTYPE or
// LANG gets utf8_sanitize() on top, on every version measured: the tab comes back as `_`, and
// so does every byte of a non-ASCII path. A daemon started by launchd or a systemd unit is
// that client, and so is a stock container. -u is the switch that wins over all three.
const US = '\x1f'; // our own wire, to bin/ghostfleet — never crosses tmux
const TF = '\t';   // the separator inside a tmux -F format — see above

const SOCK = process.argv[2] || 'cf-default';
const CONF = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
const PLAIN = process.argv.includes('--plain');
// Machine-readable sibling of --plain. --plain is formatted FOR A TERMINAL: branches
// elide, the message is clipped to 44 columns, and at a narrow width adjacent columns
// touch with no separator ("people-dupespeople-dupes") — so it cannot be parsed, only
// read. The values behind it are whole; --json emits them before the formatting.
const JSON_OUT = process.argv.includes('--json');
// --sub <name>: draw that sub-lead's grid (itself, then its children) instead of the top
// one. --json honours it, and so does the TUI on startup (the control plane can re-enter a
// sub-grid it left to attach).
const SUB_ARG = (() => { const i = process.argv.indexOf('--sub'); return i >= 0 ? (process.argv[i + 1] || '') : ''; })();
const Z = process.env.CLAUDE_FLEET_SCOPE || SOCK.replace(/^cf-/, '');

// ── colors ────────────────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', rev: '\x1b[7m', unrev: '\x1b[27m',
  red: '\x1b[38;5;203m', green: '\x1b[38;5;114m', cyan: '\x1b[38;5;80m',
  yellow: '\x1b[38;5;221m', grey: '\x1b[38;5;245m', white: '\x1b[38;5;231m',
};
const STATUS = {
  'need-you': { label: '● NEEDS YOU', color: C.red },
  working:    { label: '◆ working',   color: C.cyan },
  ready:      { label: '✓ ready',     color: C.green },
  parked:     { label: '⏸ parked',    color: C.grey },
  idle:       { label: '· idle',      color: C.grey },
  starting:   { label: '… starting',  color: C.yellow },
  // An agent whose adapter has no validated busy regex. NOT idle: we genuinely
  // cannot tell what that pane is doing, and rendering a confident "idle"/"ready"
  // it hasn't earned is the exact failure this whole layer exists to avoid.
  // The account is spent. NOT ready: the input box is still there and every ready
  // signal matches, so five limited workers rendered as a healthy fleet of five.
  //
  // EVERY GLYPH HERE MUST BE ONE COLUMN WIDE. vis() counts CODE POINTS, not columns, so
  // a 2-column character makes the line render wider than the arithmetic thinks and
  // shoves every card to its right out of alignment. This label was ⏳ (U+23F3) for
  // exactly one release: measured against a real terminal it is 2 columns, while ⧗ ⏸ ●
  // ◆ ✓ ↻ are all 1. The suite pins this, because the failure is silent and cosmetic
  // until you notice the whole grid has shifted.
  limit:      { label: '⧗ limit',     color: C.yellow },
  // Turn cut short, waiting on a human — a park does this, so a governor episode makes
  // them in bulk. Also NOT ready, and for the same reason: the input box looks normal.
  interrupted:{ label: '⚠ interrupted', color: C.yellow },
  unknown:    { label: '? unknown',   color: C.yellow },
};

// ── data ────────────────────────────────────────────────────────────────
// SAY SO WHEN A RECORD DID NOT SPLIT, once. The reason a formatter change turned into
// 122 red assertions rather than one is that nothing checked: an unsplit record is a
// perfectly plausible session called "name<sep>/path<sep>0", so every consumer went on
// working with a name that was really the whole row. Test for the SEPARATOR and for the
// COLUMN COUNT the format asks for — not for emptiness, which an unsplit record passes.
let warnedRecord = false;
function tmuxRecord(line, cols) {
  const f = line.split(TF);
  if (f.length === cols) return f;
  if (!warnedRecord) {
    warnedRecord = true;
    process.stderr.write(`fleet-grid: tmux returned a ${f.length}-field record where the ` +
      `format asks for ${cols} — this tmux rewrote the separator. tmux -V: ` +
      `${tmuxVersion() || '?'}\n`);
  }
  return null;
}
function tmuxVersion() {
  try {
    return execFileSync('tmux', ['-V'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}
function tmuxList() {
  try {
    const args = ['-u', '-L', SOCK, ...(CONF ? ['-f', CONF] : []), 'list-sessions', '-F',
      `#{session_name}${TF}#{session_path}${TF}#{session_attached}`];
    const out = execFileSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').filter(Boolean).map(l => {
      const f = tmuxRecord(l, 3);
      if (!f) return null;
      const [name, cwd, attached] = f;
      return { name, cwd: cwd || '', attached: attached === '1' };
    }).filter(Boolean).filter(s => !isTab(s.name) && !isHold(s.name));
  } catch { return []; }
}

// A TAB IS NOT A SESSION CARD. fleet-tab's terminals/editors are real tmux sessions on
// this socket (that is what keeps the fleet from reading them as agent panes), but they
// are not work and they must not be cards: a card claims a NUMBER, so a terminal
// silently renumbered every session behind it — and the digits, ⇧←→ and `Ctrl-f <p> <s>`
// all count these cards, so 2 stopped meaning what it meant a moment ago.
//   Worse, a tab shares its origin's cwd, so the transcript lookup (which is keyed by
// cwd) handed it the ORIGIN'S last message: a terminal card showing "✓ ready" and a
// summary of work it had no part in.
//   You do not lose the tab by hiding it — C-t from the session reuses the one you
// have, and ` inside it comes back here.
function isTab(name) { return /^_(?:term|edit)-/.test(name || ''); }
// The placeholder lib/agent-switch.sh holds a fleet's server open with while it swaps a
// session's agent: never a card, never counted.
function isHold(name) { return /^_hold-/.test(name || ''); }

// THE LEAD. Every project has exactly one session called `master` — it is the one the
// grid is drawn FROM, and the one work is dispatched from. Every filter here used to
// spell that as a bare `!== 'master'`; naming it once means "is this the lead" is a
// question with one answer, and the answer is not a string comparison scattered across a
// file — which is also why the WIRE carries `lead` per card (docs/mobile.md §4) instead
// of asking each client to compare that string for itself.
//   The distinction matters more than it looks, because the two consumers of gather()
// disagree about the lead ON PURPOSE. The TUI runs INSIDE master: a card for yourself is
// redundant, `q` already returns you there, and the header would count you among the
// workers you are deciding about. A remote client (docs/mobile.md) is inside nothing —
// it is a viewer of every session — so for the phone master is not "here", it is simply
// unreachable, which is exactly the bug this landed for: "it's not opening the main
// agent, just the sessions."
const LEAD = 'master';
function isLead(name) { return name === LEAD; }

// Does a status file belong to the fleet on `sock`? Scope by the SOCKET the session
// runs on — the only field that identifies the fleet. (`zellij` is the zellij session
// name, e.g. "work", NOT the project: when empty it used to match EVERY project, so
// one fleet's master going need-you painted "1 need you" on all of them — every
// project has a session named `master`. When it was set to "work" it matched none.)
// Legacy files predate `sock`: fail CLOSED — an ambiguous entry matches nothing, and
// status falls back to the live pane, rather than leaking across fleets. Each session
// rewrites its file on the next event, so this self-heals within a turn.
function ownedBy(o, sock, zScope) {
  if (o.sock) return o.sock === sock;
  return !!o.zellij && o.zellij === zScope;
}
// ── a conversation sent to the background goes on under another id ───────────
// Claude Code's /background (or ← into its agent view) ends a transcript with a
// `continued-in` line naming the id it goes on under, run by another process while the
// pane shows it. A record from before the hand-off still points at the old transcript,
// and a card built from it shows a conversation that stopped — its last line, its age,
// its last status — while the pane beside it is working. The line is evidence, so it is
// followed (bin/fleet-read does the same): to the successor's own record when it has one,
// else to its transcript, which sits beside the old one. Only the tail is read, and only
// when the file has changed size since the last poll — transcripts here run to 100MB+.
const contCache = new Map();   // transcript -> { size, next }
function continuedIn(tr) {
  let size = -1;
  try { size = fs.statSync(tr).size; } catch { return ''; }
  const hit = contCache.get(tr);
  if (hit && hit.size === size) return hit.next;
  let next = '';
  try {
    const fd = fs.openSync(tr, 'r');
    try {
      const n = Math.min(size, 65536), buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      const all = [...buf.toString('utf8').matchAll(/"continuedInSessionId":"([0-9a-fA-F-]{36})"/g)];
      if (all.length) next = all[all.length - 1][1];
    } finally { fs.closeSync(fd); }
  } catch {}
  contCache.set(tr, { size, next });
  return next;
}
function followContinued(o) {
  for (let i = 0; o && o.transcript && i < 5; i++) {
    const next = continuedIn(o.transcript);
    if (!next || next === o.session_id) break;
    const tr = path.join(path.dirname(o.transcript), `${next}.jsonl`);
    if (!fs.existsSync(tr)) break;
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(path.join(FLEET_DIR, `${next}.json`), 'utf8')); } catch {}
    // Its own record is on this fleet only if it says so; a successor with no record (or one
    // that claimed nothing) keeps the identity it was handed, and has no status of its own
    // yet — '' lets the pane decide, rather than replaying the old conversation's.
    o = (rec && rec.sock === o.sock) ? rec
      : { ...o, session_id: next, transcript: tr, status: '', continued_from: o.session_id };
  }
  return o;
}

function fleetBySlot() {
  // Index by slot, scoped to THIS fleet, keeping the newest entry per slot (avoids a
  // stale/duplicate file shadowing the live one).
  const map = new Map();
  let files = [];
  try { files = fs.readdirSync(FLEET_DIR).filter(f => f.endsWith('.json')); } catch { return map; }
  for (const f of files) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(FLEET_DIR, f), 'utf8'));
      if (!o.slot) continue;
      if (!ownedBy(o, SOCK, Z)) continue;
      const prev = map.get(o.slot);
      if (!prev || (o.ts || 0) > (prev.ts || 0)) map.set(o.slot, o);
    } catch {}
  }
  for (const [k, o] of map) map.set(k, followContinued(o));
  return map;
}

// ── card order ────────────────────────────────────────────────────────────
// The grid's order IS the fleet's numbering: the digit on each card, the 1-9
// insta-jump, `Ctrl-f <p> <s>` and ⇧←→ cycling all count cards in this order. ⇧hjkl
// rewrites it, so it has to survive in two places — a file (for this process and the
// next one) and a tmux server option (fleet-cycle runs inside `run-shell`, which
// cannot see this fleet's environment and so cannot find the file at all).
// dir/sock are parameters because the STACK screen reads other projects' fleets, and
// each one keeps its own order — defaulting to this fleet covers every other caller.
function orderFile(dir = FLEET_DIR, sock = SOCK) { return path.join(dir, `${sock}.order`); }
function readOrder(dir, sock) {
  try { return fs.readFileSync(orderFile(dir, sock), 'utf8').split('\n').map(s => s.trim()).filter(Boolean); }
  catch { return []; }
}
// Saved order first, skipping names whose session is gone; then everything the file
// has never heard of, in tmux's own order. A session created since the last reorder
// lands at the END rather than vanishing off a grid that only shows what's listed.
function applyOrder(rows, dir, sock) {
  const order = readOrder(dir, sock);
  if (!order.length) return rows;
  const left = new Map(rows.map(r => [r.name, r]));
  const out = [];
  for (const n of order) { const r = left.get(n); if (r) { out.push(r); left.delete(n); } }
  for (const r of rows) if (left.has(r.name)) out.push(r);
  return out;
}
function writeOrder(names) {
  try {
    fs.mkdirSync(FLEET_DIR, { recursive: true });
    fs.writeFileSync(orderFile(), names.join('\n') + '\n');
  } catch {}
  // Mirror onto the tmux server for fleet-cycle. ':' is the separator because tmux
  // rejects both ':' and '.' in a session name — no name can smuggle one past.
  try {
    execFileSync('tmux', ['-L', SOCK, ...(CONF ? ['-f', CONF] : []), 'set-option', '-g', '@cf_order', names.join(':')],
      { stdio: 'ignore' });
  } catch {}
}
// Move `name` `delta` places in the order and persist it. Returns its new index.
function reorderSession(name, delta) {
  const names = cards.map(c => c.name);
  const idx = names.indexOf(name);
  if (idx < 0) return -1;
  const ni = Math.max(0, Math.min(names.length - 1, idx + delta));
  if (ni === idx) return idx;                          // already at the edge
  const [moved] = names.splice(idx, 1);
  names.splice(ni, 0, moved);
  writeOrder(names);
  return ni;
}

function mtimeSec(p) { try { return Math.floor(fs.statSync(p).mtimeMs / 1000); } catch { return 0; } }

function tailText(p, maxBytes = 65536) {
  try {
    const fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

// tailText's mirror: the FIRST maxBytes of a file. Used to read a rollout's header
// without paying for the megabytes of turns behind it.
function headText(p, maxBytes = 4096) {
  try {
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(Math.min(maxBytes, fs.fstatSync(fd).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

// A CARD LINE IS ONE TRUNCATED LINE, SO IT IS STRIPPED RATHER THAN RENDERED. Reported
// from a phone: card summaries read literally `**PR #76 is up — both CI l…`. The chat
// renders markdown (web/md.js) and a card cannot: cardLines() builds a 28-column box out
// of STRINGS, and both this file and web/grid.js draw it from the same strings — which is
// the only thing keeping the phone's card and the TUI's identical. Rendering here would
// either diverge the two or put markup into a terminal, and half a bold inside an ellipsis
// is worse than plain text either way.
//   Stripped HERE, where the message is produced, rather than in either drawer: one
// implementation for the TUI, --plain and --json alike, and nothing for grid-parity to
// keep in step.
//   AND IT IS ITS OWN SIX LINES RATHER THAN AN IMPORT OF web/md.js. That was the first
// version, and the suite refused it inside a minute: `test/run.sh`'s vis35 group copies
// THIS FILE to a temp directory and runs the copy, so a relative import of a sibling
// directory resolves to nothing and the whole control plane fails to load. A grid that
// cannot start because a CLIENT file moved is a worse bug than the one being fixed. The
// chat's renderer builds a DOM tree; this flattens one line of text — same input, two
// jobs, and each is tested against what it actually has to do.
const preview = (t) => String(t == null ? '' : t)
  .replace(/```[\s\S]*?```/g, ' ')                  // a fenced block is not a summary
  .replace(/`([^`]*)`/g, '$1')                       // inline code: the text, not the ticks
  .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')       // [label](url) -> label
  .replace(/^\s{0,3}#{1,6}\s+/gm, '')                // heading marks
  .replace(/^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/gm, '')  // bullet and numbered marks
  // Emphasis, and NOT in the middle of a word: `2*3*4` is arithmetic and `a*b*c` is a
  // glob, and eating those asterisks changes what the line says. Same rule web/md.js
  // keeps, and the same reason `_` is left alone entirely — these messages are full of
  // DATABASE_URL and fleet_send.
  .replace(/(^|[^A-Za-z0-9])\*\*(\S(?:[\s\S]*?\S)?)\*\*/g, '$1$2')
  .replace(/(^|[^A-Za-z0-9])\*([^\s*](?:[\s\S]*?\S)?)\*/g, '$1$2')
  .replace(/\s+/g, ' ').trim();
// ONE LINE CAN BE BIGGER THAN THE WINDOW. Claude Code writes `attachment` records carrying
// the whole system prompt and tool schemas — 184KB measured, in a conversation sent to the
// background, written after its last reply — so a 64KB tail can hold no reply at all and
// the card read as blank beside a session that had just answered. One wider look, only on
// that miss: the poll's common case still reads 64KB.
function lastAssistant(p) {
  if (!p) return '';
  return lastAssistantIn(tailText(p)) || lastAssistantIn(tailText(p, 1048576));
}
function lastAssistantIn(txt) {
  const lines = txt.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (o.type === 'assistant') {
        const c = o.message?.content;
        if (Array.isArray(c)) {
          const t = c.filter(x => x.type === 'text').map(x => x.text).join(' ').trim();
          if (t) return preview(t);
        }
      }
      // codex rollout records. Disjoint from Claude's by `type`, so one reader handles
      // both formats without having to be told which file it was handed.
      // task_complete first because we walk BACKWARDS: it is written once, at the end of
      // a turn, and already carries the finished text — so it cannot catch a mid-turn
      // draft the way the message record it summarises can.
      if (o.type === 'event_msg' && o.payload?.type === 'task_complete') {
        const t = (o.payload.last_agent_message || '').trim();
        if (t) return preview(t);
      }
      if (o.type === 'response_item' && o.payload?.role === 'assistant') {
        const c = o.payload.content;
        if (Array.isArray(c)) {
          // codex spells its assistant text `output_text` ('text' is what the INPUT side
          // uses); accept both rather than depend on which side wrote the record.
          const t = c.filter(x => x.type === 'output_text' || x.type === 'text')
                     .map(x => x.text).join(' ').trim();
          if (t) return preview(t);
        }
      }
    } catch {}
  }
  return '';
}

// Is the session actively working right now? We read the SAME signal you do on
// screen: Claude's in-progress affordance ("esc to interrupt", shown throughout
// any generation or tool run) in the live pane. This is immune to the hook/
// transcript lag that made mtime-based guessing wrong in both directions (a long
// generation looks idle to mtime; a background-task write looks busy). A missing
// pane / capture error simply reads as not-busy.
// Claude's live spinner is "<gerund>… (<elapsed> · ↓ <n> tokens · esc to interrupt)",
// but it is COMPOSED TO FIT the pane and the elapsed counter is the first field dropped.
// In a narrow pane — the stack screen makes ~50-column panes routine — all three of
// those fields are gone and only "Flowing… (almost done thinking…)" is left, which is
// why the shape (letter, ellipsis, open paren) is what's matched rather than the timer.
// A finished turn reads "✻ Cooked for 6s": no ellipsis, so it can't collide. The letter
// before the ellipsis rules out a TRUNCATED line ("| w1 | …", "/…/path"), which is
// everywhere at narrow width — belt and braces, not a tested behaviour; see the note in
// bin/fleet-agent, which is where all of this was measured.
// Second branch: while a SUBAGENT runs, Claude swaps the one-word spinner for the
// agent's own description ("+ Adding the operator-key auth provider… (10m 15s · …)"),
// which is a phrase. It has to demand the elapsed clock, because a phrase before an
// ellipsis is also what prose looks like. Kept identical to bin/fleet-agent's
// busy_re_js — this is a FALLBACK for when that isn't reachable, not a second opinion,
// and the suite pins the two together.
// Nothing in the class is escaped: `(`, a backtick and a quote are all legal bare
// inside a character class, and escaping any of them makes this literal's .source differ
// from the adapter's by a backslash — enough to defeat the test that pins the two.
const BUSY_RE = /^\s*[^A-Za-z0-9\s]?\s*[A-Za-z]+(?:…|\.\.\.)\s?\(|^\s*[^A-Za-z0-9\s]\s*[A-Za-z]+[^(`"]*(?:…|\.\.\.) \(\d+[ms][^)]*\)\s*$/i;

// ── which agent is a session running? ────────────────────────────────────────
// A session records its agent in <sock>.<name>.agent (bin/fleet-agent writes it),
// namespaced by socket for the same reason .parked is: every project has a `master`.
// ABSENT = claude, which is what keeps every pre-existing session — and every session
// started by a path that predates agents — on exactly the old code path.
// The role of the NEWEST entry in a transcript: 'assistant' when Claude spoke last,
// 'user' when something came back to it — a tool result, a typed reply, or the output
// of a slash command. Used to tell an answered need-you from a live one.
function lastEntryRole(p) {
  if (!p) return '';
  const lines = tailText(p).split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const t = JSON.parse(lines[i]).type;
      if (t === 'assistant' || t === 'user') return t;
    } catch {}
  }
  return '';
}

// A DISPLAY LABEL for a session: what the card calls it, and nothing else. The tmux
// session name stays the identity — fleet-send addresses it, the Ctrl-f chord counts it,
// the dev-stack slot and the manifest key off its worktree — because fleet-rename exists
// to keep "worktree basename == session name" true and the rest of the fleet relies on
// that. So this is cosmetic by construction: a marker file the card reads and no other
// code path consults, which is why renaming a worker still cannot drift from its folder.
function labelOf(name) {
  try {
    const t = fs.readFileSync(path.join(FLEET_DIR, `${SOCK}.${name}.label`), 'utf8').trim();
    return t.slice(0, 40);
  } catch { return ''; }
}
function setLabel(name, text) {
  const f = path.join(FLEET_DIR, `${SOCK}.${name}.label`);
  const t = (text || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  try {
    fs.mkdirSync(FLEET_DIR, { recursive: true });
    if (t) fs.writeFileSync(f, t + '\n'); else fs.unlinkSync(f);   // empty clears it
  } catch {}
}

// The agent a LIVE session is actually running, for a project that is not the current
// one — the same explicit (dir, sock) shape readSched takes, because FLEET_DIR and SOCK
// are the screen's own profile and the Projects screen draws every profile's projects.
// Returns '' when there is no marker, which is NOT the same as claude: absent means
// nothing recorded, and only the caller knows whether a session exists to have recorded it.
function agentOfIn(dir, sock, name) {
  try {
    const a = fs.readFileSync(path.join(dir, `${sock}.${name}.agent`), 'utf8').trim();
    return /^[a-z0-9_-]+$/.test(a) ? a : '';
  } catch { return ''; }
}

function agentOf(name) {
  try {
    const a = fs.readFileSync(path.join(FLEET_DIR, `${SOCK}.${name}.agent`), 'utf8').trim();
    return /^[a-z0-9_-]+$/.test(a) ? a : 'claude';
  } catch { return 'claude'; }
}

// The busy pattern for an agent, from the adapter. Claude's is inlined above and
// never looked up, so the default path does not depend on fleet-agent existing at
// all. Everything else shells out ONCE per agent and is cached for the life of the
// process (a running grid already holds stale code until you back out and re-enter,
// per CLAUDE.md, so this cache doesn't introduce a new staleness class).
//
// A cached `null` means "this agent has no validated detector" → report unknown.
//
// Claude is NO LONGER pre-seeded. Seeding the cache meant the grid never asked the
// adapter for it, so the inline copy was a THIRD spelling of the same pattern that
// nothing kept in step — and it drifted: the adapter learned to see a running subagent
// and the grid, the one thing that actually draws the card, went on missing it. Worse,
// a suite that asserted on `fleet-agent field claude busy_re_js` stayed green through
// all of it. The adapter is the source now; BUSY_RE is what we fall back to when it
// can't be reached, which is the property the inline copy was there for.
const busyReCache = new Map();
// Resolve fleet-agent as OUR OWN SIBLING, not through PATH. If PATH happens not to
// include the fleet's bin dir, a PATH lookup fails, every non-claude agent loses its
// detector, and the grid quietly falls back to whatever the last hook said — a wrong
// answer with no error anywhere. The adapter ships in the same directory as this
// file, so ask for it there and only fall back to PATH.
const SIBLING_AGENT_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-agent');
function busyReFor(agent) {
  if (busyReCache.has(agent)) return busyReCache.get(agent);
  let re = null;
  for (const bin of [SIBLING_AGENT_BIN, 'fleet-agent']) {
    try {
      const src = execFileSync(bin, ['field', agent, 'busy_re_js'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (src && src.trim()) { re = new RegExp(src, 'i'); }
      break;                      // it ran: an empty answer is a real "no detector"
    } catch { /* not there — try the next */ }
  }
  // Claude keeps a working detector even with no adapter on disk at all — that is what
  // the inline copy is for. Every other agent's "no answer" stays null, i.e. `unknown`,
  // because inventing a pattern for one is exactly the guess this layer refuses to make.
  if (!re && agent === 'claude') re = BUSY_RE;
  busyReCache.set(agent, re);
  return re;
}

// ── what one refresh asks tmux and ps, it asks once ─────────────────────────
// Everything a refresh runs, it runs with no key being read, and a process for each session is what
// that time was made of: with 40 sessions, 0.9 s of every 1.2 s, and 2 s of every tenth. So for the
// length of one gather() the answers are kept here, and nothing outlives it: the next refresh asks
// again. Null between refreshes, when a reader asks for itself.
let once = null;   // { names, shots, panes, kids }

// A session's screen, for every reader that draws a status off one: `join` for the text with
// tmux's own line wraps undone. A NEW READER TAKES IT FROM HERE, not from accountPane, or it
// costs a process a session again. Throws for a pane that cannot be read, as accountPane does.
function paneText(sock, name, join = false) {
  if (!once || sock !== SOCK) return accountPane(sock, name, FLEET_DIR, join);
  once.shots ??= capturePanes(SOCK, once.names, FLEET_DIR);
  const shot = once.shots.get(name);
  if (!shot) throw new Error('pane not readable');
  return join ? shot.joined : shot.plain;
}

// true = working, false = not working, null = CAN'T TELL (no detector for this agent)
//
// CLAUDE_FLEET_PANE_BUSY=off answers null for every pane, as if no agent had a detector.
// It exists to prove a claim, not to tune one: with it set, a Claude card that still
// reads `working` and then `ready` got that from the mod (lib/mod-status.mjs), because
// nothing else was asked. docs/OPERATIONS.md, "The mod".
function paneBusy(sock, name) {
  if (process.env.CLAUDE_FLEET_PANE_BUSY === 'off') return null;
  const re = busyReFor(agentOf(name));
  if (!re) return null;
  try {
    const txt = paneText(sock, name);
    // Claude's live spinner: "✽ Working… (9m 31s · ↓ 34.4k tokens)" / "Baking… (27s · …)".
    // Match the elapsed timer "(<n>m|s ·", the "↓ N tokens" counter, or an interrupt
    // hint. The "(" is anchored to a digit (not the idle "(shift+tab to cycle)" or the
    // "(4h 28m)" reset clock), and the token counter to "↓" (not the idle "…save 788k
    // tokens" hint) — so an idle prompt never reads as busy.
    //
    // Test PER LINE, never the whole blob: \s in the regex matches newlines, so a
    // whole-pane test matches across line boundaries and false-positives on idle panes.
    return txt.split('\n').some(line => re.test(line));
  } catch { return false; }
}

// STOPPED ON A DIALOG, read off the pane — for an agent that can stop on one before any of its
// hooks can fire (bin/fleet-agent declares blocked_re_js only for those; codex today, whose
// first hook fires at the first prompt, after its trust, daemon and hooks-review dialogs).
// Without this a codex
// session waiting on its folder-trust or daemon dialog drew as READY: nothing else in the
// status path ever asked the pane whether a human was being waited on. Per line, like
// paneBusy, and false whenever the pattern is absent or the pane cannot be read.
function paneBlocked(sock, name) {
  const src = agentField(agentOf(name), 'blocked_re_js');
  if (!src) return false;
  let re; try { re = new RegExp(src); } catch { return false; }
  try {
    const txt = paneText(sock, name);
    return txt.split('\n').some(line => re.test(line));
  } catch { return false; }
}

// "This account is spent" — returns the reset time (e.g. "10:20pm") or null.
//
// TWO SIGNALS, AND IT NEEDS BOTH. Claude prints "You've hit your session limit ·
// resets 10:20pm" and then takes no prompt until the window rolls over — but it leaves
// the input box up, so every ready signal still matches and the card reads "✓ ready".
// Five limited workers looked like a healthy fleet of five.
//
// The text alone would be a false-positive machine. Measured on two real panes taken
// the same minute: the limited worker carries the line — and so does a session that
// merely QUOTED it, arriving with the identical "⎿ " tool-result marker, because
// reading a limited pane with capture-pane renders its output as a tool result. So the
// glyph cannot separate them either.
//   What does: the session's OWN 5h figure, painted into its status bar by Claude and
// not forgeable by anything it happens to be discussing. Really limited: 102%. Quoting
// it while healthy: 15%.
//
// Fails CLOSED. A pane under ~100 columns drops the figure entirely (Claude truncates
// its status line rather than wrapping), so the conjunction cannot be met and the
// session keeps whatever status it had — a missed limit, never a fabricated one.
// "The turn was cut short and it is waiting on you." Same shape as paneLimit: the
// pattern is anchored to the indent Claude renders its own marker at, because a session
// that merely QUOTES the sentence carries it nested deeper inside a command's output.
// Verified against the session that wrote this code, which greps for the string.
function paneInterrupted(sock, name) {
  const src = agentField(agentOf(name), 'interrupt_re_js');
  if (!src) return false;
  let re; try { re = new RegExp(src); } catch { return false; }
  try {
    const txt = paneText(sock, name);
    return txt.split('\n').some(line => re.test(line));
  } catch { return false; }
}

function paneLimit(sock, name) {
  const agent = agentOf(name);
  const f = limitFields(agent, (k) => agentField(agent, k));
  if (!f.re || !f.fig) return null;          // this agent has no such signal
  try {
    return readLimit(paneText(sock, name), f);
  } catch { return null; }
}

// Single source of truth for a session's live status, shared by the grid and the
// projects screen so they never disagree.
//   • pane shows the interrupt affordance → working (generating / running a tool)
//   • hook says 'need-you'                → blocked, waiting on you
//   • otherwise has history               → ready (idle at the prompt); new → idle
//   • busy === null (no detector for this agent) → trust a pushed hook status, else
//     report 'unknown' — never 'ready'/'idle', which would be a claim we can't back
function deriveStatus(hook, transcript, busy, hookTs, tmt) {
  if (busy) return 'working';
  // need-you is LATCHED: the hook writes it once and nothing clears it until a later
  // event overwrites the file — so if the hook stops firing for a session (a broken
  // hook path, a sandbox denial), the card stays red forever while the pane sits idle.
  // A flag is stale when the session kept working AFTER it was raised: while something
  // genuinely waits on you the transcript can't advance, so tmt > hookTs means it was
  // already dealt with. (Claude writes the assistant turn before the Notification, so
  // a real question still has hookTs >= tmt.)
  // Two ways to be stale, because the CLOCK ALONE IS NOT ENOUGH. That +5s is slop for
  // Claude writing the assistant turn either side of firing the hook — and it swallowed
  // real answers: a /login answered 3 seconds after the prompt landed INSIDE the grace,
  // and since a slash command is not a model turn, no Stop hook ever came to overwrite
  // the status either. The card stayed red for as long as the session lived, on a
  // session sitting at an idle prompt.
  //   So also ask WHO SPOKE LAST. A pending question always leaves Claude speaking
  // last; a tool result, a typed reply, or a slash command's output is a `user` entry
  // and only ever lands once the thing was dealt with. That has no ordering slop to
  // tune, which is the whole reason the window was wrong.
  if (hook === 'need-you') {
    const movedOn  = tmt && hookTs && tmt > hookTs + 5;
    const answered = tmt && hookTs && tmt >= hookTs && lastEntryRole(transcript) === 'user';
    if (!movedOn && !answered) return 'need-you';
  }
  // No pane detector for this agent. A pushed hook status is still real evidence, so
  // use it when there is one; with nothing at all, say so. Falling through to the
  // transcript test below would print '✓ ready' for a pane we never actually read.
  if (busy === null) return (hook === 'working' || hook === 'ready' || hook === 'idle') ? hook : 'unknown';
  if (transcript) return 'ready';
  return 'idle';
}

// A session parked with fleet-pause has a <sock>.<name>.parked marker (cleared on
// the next UserPromptSubmit). Parked = intentionally off, distinct from idle/ready.
// The marker is namespaced by socket so same-named workers in different fleets
// can't collide; clearParked also drops the legacy bare marker during upgrade.
function parkedFile(name) { return path.join(FLEET_DIR, SOCK + '.' + name + '.parked'); }
function clearParked(name) {
  try { fs.unlinkSync(parkedFile(name)); } catch {}
  try { fs.unlinkSync(path.join(FLEET_DIR, name + '.parked')); } catch {}   // legacy bare
}
function isParked(name) {
  try { return fs.existsSync(parkedFile(name)); } catch { return false; }
}

// ── A SESSION WHOSE AGENT HAS EXITED, BUT WHOSE CARD IS STILL HERE ───────────
// "i use parallel session and if i type exit the session is completely remove it and
// i cant reopen it easily." Typing `exit` used to end the agent, end the pane's
// command, and take the tmux session — and the card — down with it, leaving the
// conversation on disk with nothing on screen pointing at it.
//   bin/agent-here holds the pane now and writes this marker, so the session survives
// its agent. Namespaced by socket for the same reason .parked is: every project has a
// `master`, and a bare marker would report another fleet's card as exited.
//   IT IS NOT A TENTH STATUS. The nine are what a RUNNING agent is doing, and an
// exited one is not doing any of them; folding it in would make every consumer's
// status switch answer a different question in one branch. It rides beside the status
// the way `lead` and `parked`'s marker do.
function exitedFile(name) { return path.join(FLEET_DIR, SOCK + '.' + name + '.exited'); }
function isExited(name) {
  try { return fs.existsSync(exitedFile(name)); } catch { return false; }
}

// ── ASLEEP: hibernated by the fleet, not exited by a person ──────────────────
// Same marker shape and the same socket namespacing as `.exited`, and beside the status for
// the same reason. bin/fleet-hibernate writes it before it kills the pane, holding the
// conversation id that brings the session back, so a card can advertise its own way home
// rather than leaving a name with nothing behind it.
// ── QUEUED: prompts fleet-send is holding until this session's turn ends ────
// bin/fleet-send writes one record per line to <sock>.<name>.queue instead of pasting
// into a running turn (which folds the prompt INTO it), and the Stop hook delivers them
// one turn each. The count rides beside the status, like parked's marker: `working` with
// three behind it is a different card from `working` alone, and it is the only place a
// human can see that the queue exists.
function queuedCount(name) {
  try {
    const t = fs.readFileSync(path.join(FLEET_DIR, SOCK + '.' + name + '.queue'), 'utf8');
    return t.split('\n').filter(Boolean).length;
  } catch { return 0; }
}

// The target of a switch waiting on this session's turn (lib/agent-switch.sh), or ''. The
// wish is `<agent>` or `<agent>:<model>` (fleet-model codex:<model>); the card says both, as
// "codex (<model>)", and an unreadable wish says nothing rather than something wrong.
function pendingSwitchIn(dir, sock, name) {
  try {
    const m = /^([a-z0-9_-]+)(?::([A-Za-z0-9._[\]-]+))?$/.exec(fs.readFileSync(path.join(dir, `${sock}.${name}.switch`), 'utf8').trim());
    return m ? (m[2] ? `${m[1]} (${m[2]})` : m[1]) : '';
  }
  catch { return ''; }
}
function pendingSwitch(name) { return pendingSwitchIn(FLEET_DIR, SOCK, name); }
function asleepFile(name) { return path.join(FLEET_DIR, SOCK + '.' + name + '.asleep'); }
function isAsleep(name) {
  try { return fs.existsSync(asleepFile(name)); } catch { return false; }
}

// GIT IS ASKED ONCE PER CHECKOUT, NOT ONCE PER REFRESH: 40 sessions were 200 ms of `git rev-parse` a
// tick. Its answer is kept for as long as the checkout's HEAD file says the same thing, so a checkout
// shows on the next refresh. The file is only the sign to ask again and is never read for the name:
// what git prints for a detached HEAD, a branch with no commit yet or one a tag shares its name with
// is git's to say.
//   What HEAD cannot show is given a time limit. No answer (a branch with no commit yet, whose first
// one leaves HEAD as it was) is asked again in seconds. A name is asked again in a minute or two (a
// tag of the same name changes it), spread out so that 40 of them do not fall in one refresh.
const branchCache = new Map();   // cwd -> { head, until, branch }
function gitBranch(cwd) {
  const head = headOf(cwd), hit = branchCache.get(cwd);
  if (hit && hit.head === head && Date.now() < hit.until) return hit.branch;
  let branch = '';
  try {
    branch = execFileSync('git', ['-C', cwd, '--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {}
  const keep = branch || !head ? 60000 * (1 + Math.random()) : 3000;
  branchCache.set(cwd, { head, branch, until: Date.now() + keep });
  return branch;
}
// Which HEAD a folder is under and what it holds, or '' outside any repository: found the way git
// finds it, upwards from the folder's real path, through the `.git` FILE of a linked worktree or a
// submodule. A repository that keeps its refs in a reftable has a HEAD that never changes, and there
// the table list is what moves.
function headOf(cwd) {
  const text = (...p) => { try { return fs.readFileSync(path.join(...p), 'utf8'); } catch { return ''; } };
  let dir = cwd;
  try { dir = fs.realpathSync(cwd); } catch { return ''; }
  for (;;) {
    const link = /^gitdir: (.+)/.exec(text(dir, '.git'));
    for (const git of [link ? path.resolve(dir, link[1]) : path.join(dir, '.git'), dir]) {
      const head = text(git, 'HEAD');
      if (!head || (git === dir && !fs.existsSync(path.join(dir, 'objects')))) continue;
      return `${git}\n${head}${head.includes('refs/heads/.invalid') ? text(git, 'reftable', 'tables.list') : ''}`;
    }
    const up = path.dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
}

function encCwd(cwd) { return cwd.replace(/[/.]/g, '-'); }
// ── a record the NAME cannot find, found by the PANE ──────────────────────────
// fleetBySlot() is keyed by the name the hook last wrote. A session renamed by anything
// that did not also rewrite its record (a raw tmux rename, or a fleet-rename from before
// it learned to) has a record under the OLD name, so its card fell back to the folder's
// newest transcript — which after a worktree move is a directory that does not exist, and
// the card read as empty. Measured live: a renamed session with a whole conversation
// behind it, shown with no last message and "No messages yet" on the phone.
//   Two ways to recognise it, both EVIDENCE and neither a guess (fleet-hibernate's
// recover_sid says why a guess here is worse than nothing):
//   1. a record that carries this pane's id — the hook writes `pane` (as <pane_id>@<server
//      pid>, since ids restart with the server), and a rename does not change it;
//   2. the agent's own note about itself, <config>/sessions/<pid>.json, for the pane's
//      process or its child (agent-here holds the pane, the agent runs under it).
// Only for a live session with no record, and cached briefly: most cards never get here,
// and the ones that do must not cost a look at the processes on every 1.2s poll. Nor one EACH when
// the cache runs out: a tmux call and a pgrep per session was over a second in one refresh of a
// fleet of 40, every ten seconds, so they share one list of panes and one of processes.
const paneRecCache = new Map();   // name -> { at, rec }
function recordOfPane(name) {
  const hit = paneRecCache.get(name);
  if (hit && Date.now() - hit.at < 10000) return hit.rec;
  let rec = null;
  const p = panesNow().find(p => p.active && p.session === name);
  try { if (p) rec = recordFor(p.id, p.pid); } catch {}
  paneRecCache.set(name, { at: Date.now(), rec });
  return rec;
}
function recordFor(pane, pid) {
  const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  let best = null;
  try {
    for (const f of fs.readdirSync(FLEET_DIR)) {
      if (!f.endsWith('.json')) continue;
      const o = read(path.join(FLEET_DIR, f));
      if (o && o.pane === pane && o.sock === SOCK && (!best || (o.ts || 0) > (best.ts || 0))) best = o;
    }
  } catch {}
  if (best) return followContinued(best);
  for (const p of [pid, ...childPids(pid)]) {
    const note = read(path.join(CFG, 'sessions', `${p}.json`));
    const sid = note && /^[0-9a-f-]{36}$/i.test(note.sessionId || '') ? note.sessionId : '';
    if (!sid) continue;
    const o = read(path.join(FLEET_DIR, `${sid}.json`));
    // A record on ANOTHER fleet is not this pane's, whatever id it carries.
    if (o && (!o.sock || o.sock === SOCK)) return followContinued(o);
    return followContinued({ session_id: sid, cwd: note.cwd || '',
             transcript: note.cwd ? path.join(PROJECTS, encCwd(note.cwd), `${sid}.jsonl`) : '' });
  }
  return null;
}

// The children of a process, lowest pid first.
function childPids(pid) {
  let kids = once?.kids;
  if (!kids) {
    kids = new Map();
    try {
      for (const l of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).split('\n')) {
        const [kid, of] = l.trim().split(/\s+/);
        if (of) kids.set(of, [...(kids.get(of) || []), kid]);
      }
    } catch {}
    if (once) once.kids = kids;
  }
  return (kids.get(pid) || []).sort((a, b) => a - b);
}

function newestTranscript(cwd) {
  try {
    const dir = path.join(PROJECTS, encCwd(cwd));
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'))
      .map(f => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return files.length ? path.join(dir, files[0].f) : '';
  } catch { return ''; }
}

// ── codex history ────────────────────────────────────────────────────────────
// codex was the one agent with NO hooks, and still has none that run in a work profile's
// fleet or before codex trusts them (bin/fleet-agent events_off), so there nothing pushes
// it a status file — and its history lives in a layout newestTranscript() cannot
// reach: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<iso>-<uuid>.jsonl, keyed by date and
// uuid rather than by cwd. Both halves of `st?.transcript || newestTranscript(cwd)` came
// back empty, deriveStatus fell through to its last line, and every codex worker sat on
// the grid as "· idle" — which here means BRAND NEW — however long you'd been talking to
// it, with no age and no last line. The cwd it was started in is in the rollout's own
// header, so the mapping the filename doesn't carry is recoverable from the content.
//
// Day directories, newest first. The names are zero-padded, so lexicographic order IS
// chronological and no stat() is needed to sort them.
function codexDayDirs() {
  const root = path.join(CODEX_HOME, 'sessions');
  const rd = d => { try { return fs.readdirSync(d).sort().reverse(); } catch { return []; } };
  const out = [];
  for (const y of rd(root)) for (const m of rd(path.join(root, y)))
    for (const d of rd(path.join(root, y, m))) out.push(path.join(root, y, m, d));
  return out;
}

// cwd -> the newest rollout STARTED in it. Scanning reads the head of candidate files,
// so it is cached: gather() runs on a 1.2s redraw and this must not walk the whole tree
// each time. The stamp is the newest day dir and its mtime — a new rollout either lands
// in that dir (bumping its mtime) or creates a newer one, so both ways invalidate. The
// file's own growth deliberately does NOT: appending a turn cannot change WHICH file
// this is, and everything read out of it downstream is read fresh.
const rolloutCache = new Map();
function codexRolloutPath(cwd) {
  if (!cwd) return '';
  const dirs = codexDayDirs();
  const stamp = dirs.length ? `${dirs[0]}\x1f${mtimeSec(dirs[0])}` : '';
  const hit = rolloutCache.get(cwd);
  if (hit && hit.stamp === stamp) return hit.file;
  let file = '';
  outer:
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter(f => f.startsWith('rollout-') && f.endsWith('.jsonl')).sort().reverse(); } catch {}
    for (const n of names) {
      // The header line carries the cwd, but it also carries the model's full base
      // instructions — kilobytes of prose — so read a bounded chunk and match rather
      // than parse. cwd sits in the first ~200 bytes, well ahead of that text, and this
      // is the FIRST "cwd" in the file: turn_context repeats it later, which is why the
      // window is capped instead of scanning the whole line.
      const head = headText(path.join(dir, n), 4096);
      const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head);
      if (!m) continue;
      let seen = '';
      try { seen = JSON.parse(`"${m[1]}"`); } catch { continue; }
      if (seen !== cwd) continue;
      file = path.join(dir, n);
      break outer;                                   // newest-first: the first hit wins
    }
  }
  rolloutCache.set(cwd, { file, stamp });
  return file;
}

// The rollout only counts as HISTORY once a turn has actually completed in it. codex
// writes its header at startup, so a pane you have not said anything to yet ALREADY has
// a file on disk — handing that back would flip a brand-new worker straight to "✓ ready"
// (which on this grid means "has history, idle at the prompt"), the same unearned claim
// the 'unknown' status exists to avoid. And it must be THIS session's rollout that
// decides: falling back to an older one for the same cwd would print the last words of a
// conversation that pane no longer has, which is how a recycled worktree lies.
function codexTranscript(cwd) {
  const f = codexRolloutPath(cwd);
  return f && lastAssistant(f) ? f : '';
}

// `lead: true` asks for the LEAD's card as well, first, and only --json passes it.
//
// The TUI and --plain keep the fleet exactly as it was — master lives on the home screen,
// not the grid — and that is the correct answer for a reader who is sitting inside it.
// A remote client is not, so leaving master out left the phone with no way to reach the
// one session you send work to (docs/mobile.md §4).
//
// FIRST, not appended, and it is deliberately outside applyOrder(): the <sock>.order file
// is written from the TUI's own cards, so it has never held master and never will —
// merging the lead into applyOrder() would drop it at the END, behind every worker, on
// every fleet that has ever been reordered. The stack picker made this same call for the
// same reason (see sessionStatuses: `...names.filter(n => isLead(n))` first), and it
// is also just true: the lead is the card you are looking for.
//   The card ORDER the fleet numbers by is untouched — --order still excludes the lead,
// so `Ctrl-f <p> <s>` and ⇧←→ at the desk count the same sessions they always did.
// ── A SLEPT SESSION HAS NO TMUX SESSION, AND HAD NO CARD ────────────────────
// Cards were built from the live tmux list alone, so hibernating one did not mark it asleep
// — it DELETED it from the grid and from the phone. Twelve sessions vanished on the fleet
// this shipped to, and the owner's words for it were "they need to show somewhere". The
// `asleep` field added for the card could never be reached, because the row it belonged to
// was gone before anything asked.
//   So the marker is a source of sessions too. It holds the cwd and the conversation id
// written at the moment of sleeping, which is everything a card needs to say what it is and
// everything a wake needs to bring it back. Synthesised here rather than in each renderer:
// one builder still feeds the desk and the phone.
function asleepSessions(liveNames) {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(FLEET_DIR); } catch { return out; }
  const pre = SOCK + '.';
  for (const f of files) {
    if (!f.startsWith(pre) || !f.endsWith('.asleep')) continue;
    const name = f.slice(pre.length, -'.asleep'.length);
    if (!name || liveNames.has(name)) continue;      // a live session is not asleep
    let cwd = '', at = 0, id = '';
    try {
      const [ts, sid, dir] = fs.readFileSync(path.join(FLEET_DIR, f), 'utf8').trim().split('\t');
      at = Number(ts) || 0; id = sid || ''; cwd = dir || '';
    } catch {}
    out.push({ name, cwd, attached: false, asleepAt: at, asleepId: id });
  }
  return out;
}

// ── NESTED LEADS: who is whose child ────────────────────────────────────────
// bin/fleet-spawn tags a child spawned from a worker's worktree with its parent's name in
// <sock>.<child>.parent. The grid reads that tag to draw a TREE two levels deep: the top
// grid shows the sub-lead with a rollup of its workers instead of the workers themselves
// (the top lead asked for the sub-lead, not for its team), and ⏎ on that card opens the
// SUB-GRID — the sub-lead first, then only its children.
//   A tag whose parent is not on this fleet any more (stopped, never there) is ignored and
//   the child is drawn at the top: a card hidden under a parent that has no card is a
//   session nobody can reach from any screen.
function parentFile(name) { return path.join(FLEET_DIR, `${SOCK}.${name}.parent`); }
function parentOf(name) {
  try { return fs.readFileSync(parentFile(name), 'utf8').split('\n')[0].trim(); } catch { return ''; }
}
// The rollup a sub-lead's card carries. ONE shape on the wire and on the card: the phone's
// web/grid.js rollupText() words it identically, and grid-parity holds the two together.
//   `width` is the room the line has. The sentence the owner asked for — `2 workers · 1
// working · 0 need you` — is 34 columns and the desk's third line holds 28, so it gives way
// to the same facts said shorter, in a fixed order, and the first that fits wins. The
// phone passes no width and gets the whole sentence. Measured, not assumed: at 28 every
// single-digit team lands on the second form (`1 of 2 working · 1 needs you` is exactly
// 28), a two-digit one on the third, and only a three-digit team reaches the glyphs.
function rollupText(w, width = Infinity) {
  if (!w || !w.total) return '';
  const n = w.need_you || 0, k = w.working || 0;
  const need = `${n} ${n === 1 ? 'needs' : 'need'} you`;
  const forms = [
    `${w.total} worker${w.total === 1 ? '' : 's'} · ${k} working · ${need}`,
    `${k} of ${w.total} working · ${need}`,
    `${k}/${w.total} working · ${need}`,
    `◆ ${k}/${w.total} · ● ${n}`,
  ];
  const fit = forms.find(f => [...f].length <= width);
  return fit ?? forms[forms.length - 1];
}
// ── A SUB-LEAD'S CARD IS ITS TEAM'S STATE, not only its own pane's ──────────
// Seen live: a sub-lead idle at its prompt drew `✓ ready` in green on the top grid while
// one of its workers was mid-turn. Green reads as "nothing is happening there", and the
// card was the only thing on that screen standing for the whole team — the worker itself
// is one ⏎ away and not drawn. So the card takes the BUSIEST state in its subtree, and
// only two states lift it: need-you over working over whatever the lead itself is. Ready,
// parked, limit and the rest are statements about ONE session and say nothing about a
// team, so they never travel up — a parked worker under a working lead must not turn the
// card grey, and a lead at its usage limit is still the most useful thing to say when
// nobody below it is busy.
//   An asleep, exited or LOST worker does not lift anything: there is no process behind it,
// and its status is whatever it was doing when it stopped (a lost card is held at `idle`
// today, but that is a display choice and this must not lean on it) — a stale `working`
// there is exactly the lie this exists to remove.
//   Recursive, so a sub-lead under a sub-lead reports its whole team upward; `seen` is for
// a tag loop, which no spawn writes and a hand-edited marker could.
const LIFTS = ['need-you', 'working'];
// THE LEAD'S OWN STATE, kept on a lifted card. A sub-lead drawn `◆ working` because a
// worker is busy is still a session sitting at its prompt waiting for you, and hiding that
// would trade one lie for another. So the age slot — the only place on the status line
// that is the lead's own — says whose age it is and what the lead is doing: `lead ✓ 14s
// ago`. The glyph rather than the word, because `⚠ interrupted` beside `● NEEDS YOU` does
// not fit 28 columns and the glyph is the vocabulary every card already uses. `ago` is
// the first thing to go: the status label is what twoCol() would otherwise clip.
// '' on a card that was not lifted, which is then drawn exactly as before.
function leadAgeText(card, label, width = Infinity) {
  const st = card.teamStatus ?? card.team_status;
  if (!st || st === card.status) return '';
  const g = [...((STATUS[card.status] || STATUS.unknown).label)][0];
  const age = card.age == null ? '' : ` ${humanAge(card.age)}`;
  const long = `lead ${g}${age}${age ? ' ago' : ''}`;
  return [...label].length + 1 + [...long].length <= width ? long : `lead ${g}${age}`;
}
function teamStatusOf(r, kidsOf, seen = new Set()) {
  if (seen.has(r.name)) return r.status;
  seen.add(r.name);
  const live = x => !x.asleep && !x.exited && !x.lost;
  const states = [live(r) ? r.status : '',
                  ...(kidsOf.get(r.name) || []).filter(live).map(k => teamStatusOf(k, kidsOf, seen))];
  return LIFTS.find(s => states.includes(s)) || r.status;
}
// Tag, count, and cut the rows to one level of the tree. `sub` names the sub-lead whose
// grid is being drawn; without it this is the top grid.
function nestRows(rows, sub) {
  const present = new Set(rows.map(r => r.name));
  for (const r of rows) {
    const p = r.lead ? '' : parentOf(r.name);
    r.parent = (p && p !== r.name && present.has(p)) ? p : null;
  }
  const kidsOf = new Map();
  for (const r of rows) if (r.parent) kidsOf.set(r.parent, [...(kidsOf.get(r.parent) || []), r]);
  for (const r of rows) {
    const kids = kidsOf.get(r.name) || [];
    // `teamStatus` is null on a session with no children: a plain worker's card is drawn
    // from its own status exactly as before, and "was this card lifted" is one test.
    r.teamStatus = kids.length ? teamStatusOf(r, kidsOf) : null;
    // Each DIRECT worker counted by its own team's state, so the number on this card is
    // the number of cards the sub-grid behind it will draw in that colour. Counting the
    // whole subtree instead would let a card say `1 worker · 2 working`.
    const live = kids.filter(k => !k.asleep && !k.exited && !k.lost);
    r.workers = kids.length ? {
      total: kids.length,
      need_you: live.filter(k => teamStatusOf(k, kidsOf) === 'need-you').length,
      working: live.filter(k => teamStatusOf(k, kidsOf) === 'working').length,
    } : null;
  }
  if (!sub) return rows.filter(r => !r.parent);
  const head = rows.find(r => r.name === sub);
  // The sub-lead heads its own grid as an ordinary card — its last message, ⏎ attaches —
  // because the rollup it carries upstairs is this screen's header down here. Its OWN
  // status, too: its workers are drawn beside it on this screen, and a head lifted to
  // their colour would count a working worker twice in the header.
  if (head) { head.subHead = true; head.teamStatus = null; }
  return head ? [head, ...rows.filter(r => r.parent === sub)] : [];
}

// ── A SESSION THE MACHINE KILLED HAS NO MARKER, AND HAD NO CARD ─────────────
// The asleep problem again, one layer down: a crash takes the tmux server and leaves
// nothing on disk that says "this was running", so the session dropped off every screen
// while its record and its conversation sat there intact. lib/fleet-scan.mjs decides what
// counts as lost (one reader, shared with the digest and fleet-list). This only says who
// is alive: every name on the socket including tabs, plus every pane, because a session
// renamed by hand still owns the pane its old record names.
function livePanes() { return new Set(panesNow().map(p => p.id)); }
// Every pane on the socket. `active` marks those in their session's current window, so the first
// active one of a session is the pane `list-panes -t <session>` prints first.
function panesNow() {
  if (once?.panes) return once.panes;
  let panes = [];
  try {
    const out = execFileSync('tmux', ['-u', '-L', SOCK, ...(CONF ? ['-f', CONF] : []), 'list-panes', '-a', '-F',
      `#{pane_id}@#{pid}${TF}#{pane_pid}${TF}#{window_active}${TF}#{session_name}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    panes = out.split('\n').filter(Boolean).map(l => tmuxRecord(l, 4)).filter(Boolean)
      .map(([id, pid, active, session]) => ({ id, pid, active: active === '1', session }));
  } catch {}
  if (once) once.panes = panes;
  return panes;
}
function allLiveNames() {
  try {
    const out = execFileSync('tmux', ['-u', '-L', SOCK, ...(CONF ? ['-f', CONF] : []), 'list-sessions', '-F', '#{session_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return new Set(out.split('\n').filter(Boolean));
  } catch { return new Set(); }     // no server on this socket: that IS the crash case
}
function lostCards(liveNames, { lead = false, sub = '' } = {}) {
  const names = new Set([...allLiveNames(), ...liveNames]);
  // Every profile's dir, strict on the socket (lib/fleet-scan.mjs): a session whose process
  // ran with another profile's fleet dir left its records there, and only this looks.
  return lostSessions({ dir: FLEET_DIR, dirs: LOST_DIRS, sock: SOCK, live: names, panes: livePanes(), cfg: CFG, started: serverStart(SOCK, CONF) })
    // The lead follows the same rule the live list does: the TUI is drawn from inside it,
    // and only --json (the phone) carries its card.
    .filter(l => !isLead(l.name) || (lead && !sub))
    .map(l => ({ name: l.name, cwd: l.cwd, attached: false, lostAt: l.at, lostId: l.id, lostTranscript: l.transcript, lostAgent: l.agent }));
}

function gather(opts) {
  once = { names: [] };
  try { return gatherRows(opts); } finally { once = null; }
}
// ── HOW MANY THINGS WAIT ON THE OWNER in this project: its lead's ledger ─────────────────────
// The phone's Queue and /ledger list them, and this screen said nothing: a project with nine
// questions open drew "0 need you", which counts sessions stopped on a prompt. The same items by
// the same reader (forYouItems), so the three cannot disagree. The lead's only, as on the phone: a
// worker's questions are its lead's to answer. Re-read when the file moves, not at every frame.
let leadId = '', heldSeen = { key: '', n: 0 };
function forYouCount() {
  if (!LEDGER || SUB || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(leadId)) return 0;
  const file = LEDGER.ledgerFile(FLEET_DIR, leadId);
  try {
    const st = fs.statSync(file), key = `${file} ${st.mtimeMs} ${st.size}`;
    if (heldSeen.key !== key) heldSeen = { key, n: LEDGER.forYouItems(LEDGER.parseLedger(fs.readFileSync(file, 'utf8')), Date.now()).length };
    return heldSeen.n;
  } catch { return 0; }
}
// The count, and the command that lists them where it works (typed to the lead: this grid opens
// from there). In `room` columns the words give way before the number does; '' when nothing waits.
function forYouText(n, room = Infinity) {
  if (!n) return '';
  const forms = [`${n} for you: /ledger in ${LEAD}`, `${n} for you: /ledger`, `${n} for you`];
  return forms.find(f => f.length <= room) || '';
}
function gatherRows({ lead = false, sub = '' } = {}) {
  const live = tmuxList();
  const liveNames = new Set(live.map(s => s.name));
  const slept = asleepSessions(liveNames);
  const lost = lostCards(new Set([...liveNames, ...slept.map(s => s.name)]), { lead, sub });
  const sessions = [
    ...(lead && !sub ? live.filter(s => isLead(s.name)) : []),
    ...applyOrder(live.filter(s => !isLead(s.name))),
    ...slept,
    ...lost,
  ];
  once.names = sessions.filter(s => !s.asleepAt && !s.lostAt).map(s => s.name);
  const fleet = fleetBySlot();
  leadId = (fleet.get(LEAD) || {}).session_id || '';
  const nowS = Math.floor(Date.now() / 1000);
  // Once, here, and not inside the map: see prNumbers() for why nine calls is the wrong
  // shape and for why this one cannot reach the network.
  const prs = prNumbers();
  return nestRows(sessions.map(s => {
    const gone = !!(s.asleepAt || s.lostAt || accountPanePrivate(FLEET_DIR, SOCK, s.name));
    const st = fleet.get(s.name) || (gone ? undefined : recordOfPane(s.name) || undefined);
    // A lost card's agent is its conversation's (codex's is a rollout, Claude's a transcript),
    // which the scan found; the marker is absent for a session no switch ever touched.
    const agent = s.lostAgent || agentOf(s.name);
    const folder = st?.folder || (s.cwd ? path.basename(s.cwd) : s.name);
    const branch = st?.branch || (s.cwd ? gitBranch(s.cwd) : '');
    // Dispatched on the agent, not tried in turn: newestTranscript() keys purely off the
    // cwd, so on a worktree that USED to run claude it happily returns that old transcript
    // for the codex session standing there now — a wrong answer that looks like a right
    // one, since the card would show a real message with a real timestamp.
    // A SLEPT CARD READS ITS OWN CONVERSATION, NOT THE FOLDER'S NEWEST. Every session in a
    // checkout shares a project directory, so newestTranscript() answers with whichever
    // conversation was written last — which for a sleeping session is somebody else's. Seen
    // immediately: seven slept cards in one fleet all showing the same last message, each of
    // them a neighbour's. The marker records the conversation id that was live at the moment
    // of sleeping, which is exactly the one the card is about.
    const transcript = s.lostTranscript ? s.lostTranscript
      : (s.asleepId && s.cwd)
      ? path.join(CFG, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), s.asleepId + '.jsonl')
      : (st?.transcript ||
         (agent === 'codex' ? codexTranscript(s.cwd || '') : newestTranscript(s.cwd || '')));
    const tmt = transcript ? mtimeSec(transcript) : 0;    // last transcript write = age display only
    // A slept session has no pane to read, so it is never asked. Probing one costs a tmux
    // round trip that answers "not found" and would land as "not busy", which reads as
    // ready — a card claiming a session is waiting for input when its process is gone.
    // THE MOD'S STATE, WHEN THERE IS ONE TO BELIEVE, AND THEN THE PANE IS NOT READ. A Claude
    // session with mods/ghostfleet loaded writes what it is doing from inside (a turn
    // started, a turn ended, a dialog is up), which is the thing paneBusy and the
    // need-you latch below can only infer. lib/mod-status.mjs decides whether the record
    // is still being written; when it is not, everything below runs as it always did.
    const ms = gone ? null : modState(st);
    const busy = ms ? ms === 'working' : gone ? false : paneBusy(SOCK, s.name);
    let status = s.asleepAt ? (st?.status || 'unknown')
               : ms || deriveStatus(st?.status || '', transcript, busy, st?.ts || 0, tmt);
    if (!busy && isParked(s.name)) status = 'parked';     // intentionally off (fleet-pause)
    // A dialog outranks ready: it is the one idle-looking state that needs you to act.
    else if (!busy && !gone && !ms && paneBlocked(SOCK, s.name)) status = 'need-you';
    // A LOST CARD IS NEVER need-you, AND NEVER COUNTED AS ANYTHING LIVE. Its record holds
    // whatever the session was doing when the machine went down, and a crash mid-question
    // would otherwise paint a dead session in the need-you red and count it in the header.
    // `idle` is the status nobody counts, and `lost` beside it says what really happened.
    if (s.lostAt) status = 'idle';
    // Checked last and only on a session that is neither generating nor deliberately
    // off: those two already describe it better. A limited session looks exactly like a
    // ready one — same input box, same prompt — so nothing but the pane can tell.
    let limitAt = null;
    // A non-claude agent is asked even when it reads as working: its busy detector can match a
    // spinner line still in the scrollback, and a spent codex accepts no prompt. The pane's two
    // signals together (the agent's sentence AND its own figure at zero) are what make that safe.
    if ((!busy || (!ms && agent !== 'claude')) && !gone && status !== 'parked') {
      // From the mod, the limit is the engine's own 5h figure and `interrupted` is
      // already the state; neither needs the pane.
      limitAt = ms ? modLimitAt(st) : paneLimit(SOCK, s.name);
      // Claude's Notification hook files the inbox row for its own limit; an agent without that
      // hook gets it from the first reader that sees the pane (once per episode).
      if (!ms && agent !== 'claude') {
        if (limitAt) noteLimit({ dir: FLEET_DIR, sock: SOCK, name: s.name, at: limitAt });
        else clearLimitNote({ dir: FLEET_DIR, sock: SOCK, name: s.name });
      }
      if (limitAt) status = 'limit';
      // Limit wins if both are showing: it says WHY the session is stuck and when it
      // comes back, where "interrupted" only says it stopped.
      else if (!ms && paneInterrupted(SOCK, s.name)) status = 'interrupted';
    }
    let loginReason = null, orgStopped = false, opens = null;
    // STOPPED ON THE OTHER-ORGANIZATION DIALOG (lib/org-dialog.mjs) is waiting on the owner, whatever
    // else the pane or the record says: it has no spinner, so it read as `ready`, and a limit line
    // still in view above it would have made it `limit`, which waits for a clock instead. Off the
    // same text as the sign-in. A session whose mod says `working` is taken at its word until its
    // transcript has been still for a minute: the dialog comes up at the start of a turn, and a turn
    // that is running writes.
    if (!gone && agent === 'claude' && (!busy || (ms && nowS - tmt > 60))) {
      let pane = '';
      try { pane = paneText(SOCK, s.name, true); } catch {}
      if (!busy) loginReason = accountLoginReason(pane) || (signinRanOut(pane) ? RAN_OUT : null);
      orgStopped = onOrgDialog(pane);
      // Claude's questions at a session's start, about its default mode and its consent to run without
      // asking first, wait on the owner the same way: a new ghost stood on the consent and read as ready.
      opens = orgStopped ? null : opensOnAsk(pane);
      if (loginReason || orgStopped || opens) status = 'need-you';
      if (orgStopped || opens) limitAt = null;
    }
    // A lost card's age is how long ago it DIED, the question its line answers. That is the
    // last time anything saw it alive (lib/fleet-scan.mjs: the governor's stamp, else its
    // last write), not its transcript's last write: a session idle for ten days that died
    // half an hour ago read `lost 10d`, which is the card you dismiss rather than reopen.
    const ageBase = s.lostAt || tmt || st?.ts || 0;
    const age = ageBase ? Math.max(0, nowS - ageBase) : null;
    const mk = readSched(s.name);                 // socket-namespaced marker
    const sched = schedPending(mk, nowS) ? mk : null;
    // A SWITCH WAITING ON THIS SESSION'S TURN (lib/agent-switch.sh) takes the message line:
    // the session goes on looking exactly as it did until the switch fires, and "why is it
    // still claude?" is the question the card is asked meanwhile. One field, so the phone's
    // --json gets it from the same producer.
    const switchingTo = pendingSwitch(s.name);
    return { name: s.name, cwd: s.cwd || '', folder, branch, status, age, loginReason, orgStopped, opens,
             // A rotation (bin/fleet-rotate) is the same wish file with `rotate` in it: the same agent
             // on a fresh conversation, which "switching to rotate" would only misname.
             msg: orgStopped ? 'another organization: open it and choose (Enter or Esc can quit it)' : opens === 'mode' ? 'Claude asks whether auto mode becomes your default: open it and answer' : opens ? 'Claude asks for your consent to run without asking first: open it and answer' : switchingTo === 'rotate' ? 'rotating to a fresh conversation…' : switchingTo ? `switching to ${switchingTo}…` : lastAssistant(transcript), switchingTo,
             // Where `status` came from: `mod` when the session's own plugin wrote it,
             // `pane` when it was read off the screen. --json only; the card looks the same.
             statusFrom: ms ? 'mod' : 'pane',
             attached: s.attached, sched, agent, label: labelOf(s.name), limitAt, lead: isLead(s.name),
             // ONE BUILDER FEEDS BOTH SCREENS: bin/fleet-serve.mjs shells out to this
             // file's --json, so the phone gets this field without a second producer —
             // which is docs/mobile.md §3's rule, one producer of "what is this session
             // doing".
             exited: isExited(s.name),
             // Either the marker put it here, or one exists beside a live session (a wake
             // that timed out leaves that shape). Both are asleep as far as a card is
             // concerned, and the second is how a live session ends up under an asleep card.
             asleep: !!s.asleepAt || isAsleep(s.name),
             // Killed by the machine rather than by a person: a record, a transcript, and
             // nobody under the name. Beside the status like the two above. ⏎ reopens it on
             // its own conversation (fleet-restart --reopen), x forgets it.
             lost: !!s.lostAt,
             queued: queuedCount(s.name),
             // null, never 0 or '': the card tests it for truth, and a PR numbered 0 does
             // not exist while an empty string would read as "no PR" in one place and as a
             // present-but-blank field in another.
             pr: (branch && prs.get(branch)) || null };
  }), sub);
}

// The summary line, counted ONCE for all three consumers: the TUI header, --plain's
// first line, and --json's `counts`. It was inline in renderGrid, and --plain kept its
// own three-of-the-six copy; a third copy for --json is how the fleet ends up reporting
// two different numbers for the same fleet in the same second, which is precisely the
// drift the phone design forbids (docs/mobile.md §3: one producer of "what is this
// session doing"). One function means a new status can only be added in one place.
//
// LIMIT AND INTERRUPTED ARE THEIR OWN BUCKETS AND ARE NEVER FOLDED INTO READY. Both
// leave the input box up and match every ready signal, so five workers at a usage
// ceiling counted as "5 ready" is the summary lying at exactly the glance you would act
// on. The keys are the wire names (need_you, not need-you) because this object IS the
// `counts` object --json emits.
//
// Six buckets, not nine, and deliberately: these are the six the header shows. `idle`,
// `starting` and `unknown` are carried per card and counted by nobody — a consumer that
// wants them reads cards[], and must not infer them by subtracting these six from
// cards.length as though the remainder were one status.
//
// A CARD IS COUNTED AS IT IS DRAWN: a sub-lead lifted to working by its team counts as
// working, so the header never says `0 working` over a cyan card. One count per CARD, not
// per session — the workers behind it are not on this screen, and the sub-grid's header
// counts them.
function statusCounts(cards) {
  const n = s => cards.filter(c => (c.teamStatus || c.status) === s).length;
  return {
    need_you:    n('need-you'),
    working:     n('working'),
    ready:       n('ready'),
    parked:      n('parked'),
    limit:       n('limit'),
    interrupted: n('interrupted'),
  };
}

// ^T / ^N on the grid: a terminal or the editor on the SELECTED card's folder, falling
// back to the project root (master's cwd) when the selection isn't a session — pressing
// it on "+ new session" should still give you a terminal, not nothing.
//
// fleet-tab creates or reuses the session; we then hand back an ordinary `attach`
// choice, so the control-plane loop opens it through the path it already has for every
// other session. No new verb in bin/ghostfleet, and the tab is attached, not merely
// created in the background where you'd have no way to reach it (it has no card).
//
// The name has to be predicted to build that choice, so it uses the SAME sanitising
// fleet-tab does. If they ever drift, this attaches to a session that isn't there —
// which is why the test asserts the predicted name against the one really created.
function tabName(kind, from) { return `_${kind}-${String(from).replace(/[.:]/g, '_')}`; }
function tabChoice(kind) {
  const card = items[sel]?.card;
  const home = tmuxList().find(s => s.name === 'master');
  const cwd  = card?.cwd || home?.cwd || process.cwd();
  const from = card?.name || 'master';
  const bin  = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-tab');
  try {
    execFileSync(bin, [kind, SOCK, cwd, from], { stdio: 'ignore' });
  } catch {                            // no editor installed, no tmux — stay on the grid, and say so:
    // fleet-tab's own reason goes to a tmux status line, which this screen does not have. Short:
    // the line is cut at the window's width, and what is cut first is the way out.
    wtRmMsg = kind === 'edit' && !editorFound()
      ? `no '${editorName()}' for ^N — re-run the installer, or set CLAUDE_FLEET_EDITOR`
      : `fleet-tab could not open ${kind === 'edit' ? 'the editor' : 'a terminal'} here`;
    return '';
  }
  return `attach${US}${tabName(kind, from)}`;
}

// A SUB-LEAD IS STOPPED WITH ITS WORKERS, by fleet-stop rather than here: the children
// are reclaimed through fleet-clean's gates (squash-aware, #16), and one implementation of
// "stop a sub-lead" is what lets this screen, the phone and the CLI mean the same thing.
// Detached, because a reclaim per child can take a while and the grid must keep drawing.
function stopSubLead(name) {
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-stop');
  try {
    const c = spawn(bin, ['-s', SOCK, '--children', name], { detached: true, stdio: 'ignore',
      env: { ...process.env, CLAUDE_FLEET_DIR: FLEET_DIR } });
    c.unref();
  } catch {}
}
function killSession(name) {
  // Said before the kill, for the session's own SessionEnd: it cannot tell this from a computer
  // shutting down (hooks/fleet-event.sh), and would leave a lost card for what was just closed.
  try { fs.writeFileSync(path.join(FLEET_DIR, `${SOCK}.${name}.asked`), ''); } catch {}
  try {
    execFileSync('tmux', ['-L', SOCK, ...(CONF ? ['-f', CONF] : []), 'kill-session', '-t', name], { stdio: 'ignore' });
  } catch {}
  clearParked(name);   // clear any park marker (namespaced + legacy)
  // Drop the agent marker too, or a later session that reuses this name inherits a
  // dead one's agent and launches the wrong CLI.
  try { fs.unlinkSync(path.join(FLEET_DIR, `${SOCK}.${name}.agent`)); } catch {}
  // ...and the parent tag, for the same name-reuser reason: a top-level worker that takes
  // this name must not start reporting to somebody else's sub-lead.
  try { fs.unlinkSync(parentFile(name)); } catch {}
  // An asleep card has no tmux session — the kill above does nothing for it and the marker
  // IS the card, so leaving it kept a stopped session on the grid. Same list as fleet-stop.
  try { fs.unlinkSync(asleepFile(name)); } catch {}
  try { fs.unlinkSync(exitedFile(name)); } catch {}
  // A lost card can be this file and nothing else (lib/fleet-scan.mjs): dismissed, it goes for good.
  try { fs.unlinkSync(path.join(FLEET_DIR, `${SOCK}.${name}.ended`)); } catch {}
  // drop its status file(s) so the card disappears (the conversation history in
  // ~/.claude/projects is untouched — you can re-open it later from `new`).
  let files = [];
  try { files = fs.readdirSync(FLEET_DIR).filter(f => f.endsWith('.json')); } catch {}
  for (const f of files) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(FLEET_DIR, f), 'utf8'));
      // scope by socket: a bare slot match would delete ANOTHER fleet's same-named
      // (e.g. `master`) status file
      if (o.slot === name && ownedBy(o, SOCK, Z)) fs.unlinkSync(path.join(FLEET_DIR, f));
    } catch {}
  }
}

// ── pause / resume (cost control) ───────────────────────────────────────────
// fleet-pause interrupts the worker (Escape-retry, pane-diff verified) then writes
// the .parked marker; run it detached so the TUI never blocks on the retry loop.
function pauseSession(name) {
  try {
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-pause');
    spawn(bin, ['-s', SOCK, name], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}
function resumeSession(name) {
  clearParked(name);
}

// ── worker → master auto-nudge, PER SESSION ─────────────────────────────────
// Same markers as the per-project page (projects screen → ,) but namespaced with
// the session: <sock>.<session>.notify-lead[-off]. Most specific wins, so one noisy
// worker can be silenced without touching the project — and one worker can push
// while the rest of the project stays quiet. (hooks/fleet-event.sh reads these.)
function projPushOn() {                       // what "inherit" resolves to here
  if (fs.existsSync(path.join(FLEET_DIR, SOCK + '.notify-lead-off'))) return false;
  if (fs.existsSync(path.join(FLEET_DIR, SOCK + '.notify-lead'))) return true;
  return fs.existsSync(path.join(HOME, '.config', 'ghostfleet', 'notify-lead'));
}
function sessPushFiles(name) {
  return { on: path.join(FLEET_DIR, `${SOCK}.${name}.notify-lead`),
           off: path.join(FLEET_DIR, `${SOCK}.${name}.notify-lead-off`) };
}
function sessPush(name) {                     // 'on' | 'off' | 'inherit'
  const f = sessPushFiles(name);
  try { if (fs.existsSync(f.off)) return 'off'; if (fs.existsSync(f.on)) return 'on'; } catch {}
  return 'inherit';
}
function cycleSessPush(name) {                // inherit → on → off → inherit
  const f = sessPushFiles(name), cur = sessPush(name);
  try { fs.mkdirSync(FLEET_DIR, { recursive: true }); } catch {}
  try { fs.unlinkSync(f.on); } catch {}
  try { fs.unlinkSync(f.off); } catch {}
  if (cur === 'inherit') { try { fs.writeFileSync(f.on, ''); } catch {} }
  else if (cur === 'on') { try { fs.writeFileSync(f.off, ''); } catch {} }
  // 'off' → inherit: both markers already removed
}

// ── scheduling (send a message to a session at a time) ──────────────────────
function parseWhen(str) {
  const s = String(str || '').trim().toLowerCase();
  let m;
  if ((m = s.match(/^\+(\d+)\s*([hm])$/)))            // +2h, +30m
    return Math.floor(Date.now() / 1000) + (+m[1]) * (m[2] === 'h' ? 3600 : 60);
  if ((m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/))) {   // 3:50am, 15:30, 9
    let h = +m[1]; const min = m[2] ? +m[2] : 0; const ap = m[3];
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    const d = new Date(); d.setHours(h, min, 0, 0);
    let t = Math.floor(d.getTime() / 1000);
    if (t <= Math.floor(Date.now() / 1000)) t += 86400;        // already passed -> tomorrow
    return t;
  }
  return null;
}
function clockLabel(epoch) {
  const d = new Date(epoch * 1000);
  let h = d.getHours(); const m = d.getMinutes();
  const ap = h >= 12 ? 'p' : 'a'; h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')}${ap}`;
}
// Markers are namespaced by socket (<sock>.<session>.sched) so the same-named
// session — above all 'master', which EVERY project has — can't collide across
// projects that share one profile's fleet dir. dir/sock default to this grid's
// own project; the projects screen passes another project's fleet dir + socket so
// it can schedule a message to that project's master.
// The name of the file and what it means are lib/sched-marker.mjs, for the limit resumer reads it too.
// One past its time is still a schedule while bin/fleet-schedule holds it behind a question: the card goes
// on showing it, because what is not shown cannot be cancelled.
function schedMarker(session, dir = FLEET_DIR, sock = SOCK) { return schedFile(dir, sock, session); }
function readSched(session, dir = FLEET_DIR, sock = SOCK) { return readSchedFile(dir, sock, session); }
function cancelSchedule(session, dir = FLEET_DIR, sock = SOCK) {
  // kill the waiter (it's a detached process-group leader, so -pid kills its
  // sleep + caffeinate too) and drop the marker.
  const m = readSched(session, dir, sock);
  if (m && m.pid) {
    try { process.kill(-m.pid, 'SIGTERM'); } catch {}
    try { process.kill(m.pid, 'SIGTERM'); } catch {}
  }
  try { fs.unlinkSync(schedMarker(session, dir, sock)); } catch {}
}
function schedule(session, whenStr, msg, sock = SOCK, dir = FLEET_DIR, env = null) {
  const at = parseWhen(whenStr);
  if (!at) return false;
  cancelSchedule(session, dir, sock);       // replace, never stack
  let pid = 0;
  try {
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-schedule');
    const opts = { detached: true, stdio: 'ignore' };
    if (env) opts.env = { ...process.env, ...env };   // target profile's config/fleet dir
    const child = spawn(bin, [sock, session, String(at), msg], opts);
    pid = child.pid; child.unref();
  } catch { return false; }
  try { fs.writeFileSync(schedMarker(session, dir, sock), JSON.stringify({ at, msg, pid })); } catch {}
  return true;
}

// ── text helpers ────────────────────────────────────────────────────────
// In CELLS, not characters: `✅` and `日` take two, and a card padded by characters pushed its own
// right border out by one for each of them, and every card after it on the row.
function vis(s) { return cellWidth(s); }
function cutTo(s, w) {
  let out = '', n = 0;
  for (const ch of s) { n += vis(ch); if (n > w) break; out += ch; }
  return out;
}
function clip(s, w) { s = String(s ?? ''); return vis(s) <= w ? s : w < 1 ? '' : cutTo(s, w - 1) + '…'; }
function padEndV(s, w) { s = clip(s, w); return s + ' '.repeat(Math.max(0, w - vis(s))); }
// The same two questions for a line that carries colour, or a link (osc8), whose codes take no
// cell. clip() would count them, and would cut one in half.
const SGR = /(\x1b\[[0-9;]*m|\x1b\]8;[^\x1b\x07]*(?:\x1b\\|\x07))/;
const isSgr = (t) => t.startsWith('\x1b');
function visSgr(s) { return s.split(SGR).reduce((n, t) => n + (isSgr(t) ? 0 : vis(t)), 0); }
function clipSgr(s, w) {
  if (visSgr(s) <= w) return s;
  let left = Math.max(0, w - 1), out = '', link = false;
  for (const t of s.split(SGR)) {
    if (isSgr(t)) { out += t; if (t[1] === ']') link = /^\x1b\]8;[^;]*;[^\x1b\x07]/.test(t); continue; }
    // A link left open by the cut would run on over everything drawn after it.
    if (vis(t) > left) return out + cutTo(t, left) + '…' + (link ? '\x1b]8;;\x1b\\' : '') + C.reset;
    out += t; left -= vis(t);
  }
  return out;
}
// At spaces, with the colour in force carried across each break. A word wider than the line is
// left for clipSgr to cut.
function wrapSgr(s, w) {
  const lines = [];
  let cur = '', used = 0, pending = '', active = '';
  for (const t of s.split(/(\x1b\[[0-9;]*m|\s+)/)) {
    if (!t) continue;
    if (isSgr(t)) { cur += t; active = t === C.reset ? '' : active + t; continue; }
    if (/^\s/.test(t)) { if (used) pending = ' '; continue; }
    if (used && used + pending.length + vis(t) > w) { lines.push(cur + C.reset); cur = active; used = 0; pending = ''; }
    cur += pending + t; used += pending.length + vis(t); pending = '';
  }
  if (used) lines.push(cur + C.reset);
  return lines.length ? lines : [''];
}
// The rows of a list that fit in `room`, cut around the cursor, in the shape the stack screen
// draws: a `↑ N more` / `↓ N more` takes a row of its own and counts the row it took.
function windowLines(lines, sel, room) {
  if (lines.length <= room) return lines;
  const top = Math.max(0, Math.min(sel - Math.floor(room / 2), lines.length - room));
  const shown = lines.slice(top, top + room);
  if (room < 3) return shown;
  const below = lines.length - (top + room);
  if (top > 0) shown[0] = `   ${C.dim}↑ ${top + 1} more${C.reset}`;
  if (below > 0) shown[room - 1] = `   ${C.dim}↓ ${below + 1} more${C.reset}`;
  return shown;
}
function twoCol(l, r, w) {
  l = clip(l, w - vis(r) - 1);
  const gap = Math.max(1, w - vis(l) - vis(r));
  return l + ' '.repeat(gap) + r;
}
function humanAge(a) {
  if (a == null) return '';
  if (a < 60) return `${a}s`;
  if (a < 3600) return `${Math.floor(a / 60)}m`;
  return `${Math.floor(a / 3600)}h${Math.floor((a % 3600) / 60)}m`;
}

// ── card rendering ────────────────────────────────────────────────────────
const CW = 30; // inner content width
// A SEARCH'S LOOK, from the palette the cards already wear (see srchQ). `hl` is null with
// no search up; otherwise { q, hit }. A hit is drawn bold — the weight the selected card
// already has, without its reversed top rule, so the cursor still reads as the cursor —
// and the letters that matched are reversed in the card's own colour, which reads the
// same on a red NEEDS YOU card as on a cyan working one because it IS that colour. A miss
// is dimmed, the way the `+ new session` card always is when it is not selected: still in
// its place, still its status colour, just quieter. The selected card is never dimmed —
// the cursor parked on a miss (nothing matched) has to stay findable.
function srchWrap(color, hl) {     // an unselected card's lead-in; selected ones never ask
  return !hl ? color : hl.hit ? `${C.bold}${color}` : `${C.dim}${color}`;
}
// Reverse the matched letters of `line` inside [from, to). On the selected card's top
// rule — already reversed whole — the match is the part that is NOT, so it inverts the
// other way. Offsets are taken on the plain line before any colour goes in, and the
// codes added are zero-width, so every card stays exactly CW+2 columns.
function srchMark(line, from, to, q, inverted) {
  const sp = matchSpan(line.slice(from, to), q);
  if (!sp) return line;
  const [a, b] = [from + sp[0], from + sp[1]];
  const [on, off] = inverted ? [C.unrev, C.rev] : [C.rev, C.unrev];
  return line.slice(0, a) + on + line.slice(a, b) + off + line.slice(b);
}
function cardLines(card, selected, idx, hl = null) {
  // A sub-lead's card wears its TEAM's status (see teamStatusOf); every other card's
  // teamStatus is null and this is its own status, as it always was.
  const meta = STATUS[card.teamStatus || card.status] || STATUS.starting;
  // A SLEEPING CARD IS DRAWN IN THE GREY `parked` AND `idle` ALREADY USE. It is not
  // running, and a card lit in its last status' colour claims otherwise. No new colour:
  // this is the palette's own grey, the same one the two other not-working states take.
  const color = (card.asleep || card.lost) ? C.grey : meta.color;
  // 1-9 prefix = the digit that jumps straight to this card (see onKey)
  const num = idx >= 0 && idx < 9 ? `${idx + 1} ` : '';
  // A labelled card is titled by the label; an unlabelled one is unchanged.
  const title = clip(`─ ${num}${card.label || card.name} `, CW);
  const top = `╭${title}${'─'.repeat(Math.max(0, CW - vis(title)))}╮`;
  const idle = card.age == null ? '' : (card.status === 'working' ? `busy ${humanAge(card.age)}` : `${humanAge(card.age)} ago`);
  // For a limited session the reset time is the only number that matters — "55m ago"
  // says when it last spoke, which is not the question you are asking of that card.
  // A backlog outranks the age: `● working  queued: 2` is the fact that changes what
  // you do next (the next send waits behind those two), and it fits beside the longest
  // status label in the 28 columns this line has.
  const right = card.sched ? `@${clockLabel(card.sched.at)}`
              : card.status === 'limit' && card.limitAt ? `↻ ${card.limitAt}`
              : card.queued ? `queued: ${card.queued}`
              : leadAgeText(card, meta.label, CW - 2) || idle;   // @ = scheduled send
  // ── AN EXITED SESSION SAYS SO WHERE ITS STATUS WOULD BE ───────────────────
  // The agent is gone; the pane and the card are not (bin/agent-here holds them). None
  // of the nine statuses describes that — they are what a RUNNING agent is doing — and
  // the one it would otherwise show is whatever it was doing when it stopped, which is
  // the most misleading thing the card could say. The status slot is where the eye
  // already goes, so it is where this belongs.
  //   `⏎ resumes` because the way back is the way in: entering the session lands on the
  // held pane, which is already asking for Enter. No new verb, no new key.
  // ── AND AN ASLEEP ONE SAYS SO IN THE SAME SLOT, FOR THE SAME REASON ───────
  // Reported from the desk: a hibernated session drew as `? unknown  5h17m ago`.
  // `--plain` and `--json` had said `asleep` since the markers were added; the
  // INTERACTIVE card was the one reader that never asked. It falls out of how the status
  // is derived — an asleep session has no pane to read and usually no status file left,
  // so it lands on `unknown`, which is the fleet saying "I cannot tell" about the one
  // case it can tell exactly.
  //   THE AGE STAYS ON THIS LINE, unlike the exited card, and that is deliberate rather
  // than inconsistent: "how long has it been out" is the question you ask of a sleeping
  // session and not of an exited one. `☾ asleep 5h17m` is 14 columns and `⏎ wakes` is 7,
  // which fits the 28 this line has with room to spare — measured, because a label that
  // fits at one width and not another is this file's most repeated bug.
  const asleepAge = card.age == null ? '' : ` ${humanAge(card.age)}`;
  // A LOST card keeps its age for the asleep reason: "how long ago did it die" is the
  // question, and it decides whether you reopen or dismiss. `✕ lost 6d23h` is 12 columns
  // and `⏎ reopen` 8, inside the 28 with room to spare.
  const l1 = card.lost
    ? `│ ${padEndV(twoCol(`✕ lost${asleepAge}`, '⏎ reopen', CW - 2), CW - 2)} │`
    : card.asleep
    ? `│ ${padEndV(twoCol(`☾ asleep${asleepAge}`, '⏎ wakes', CW - 2), CW - 2)} │`
    : card.exited
    ? `│ ${padEndV(twoCol('✗ exited', '⏎ resumes', CW - 2), CW - 2)} │`
    : `│ ${padEndV(twoCol(meta.label, right, CW - 2), CW - 2)} │`;
  // Name the agent on the card whenever it isn't the default. Without this an
  // "unknown" or a differently-behaving status is unreadable — you can't tell whether
  // the fleet is confused or the session simply isn't Claude. Claude cards are left
  // exactly as they were (no marker, no width change).
  // This line leads with the WORKTREE, because that is the thing the session is sitting
  // in and it was previously invisible: it read `branch || folder`, so the branch always
  // won and the folder only showed when there wasn't one. On a fleet where the two
  // differ — a session in `cache-keys` on branch `feat/invoice-cache-warming` —
  // the card named the branch and never said which checkout it was.
  // The branch is appended only when it ADDS something; on most worktrees it is the same
  // string twice, and the line is 28 columns.
  //   With a label on top, the session name takes the second slot instead: it is what
  // fleet-send/fleet-read address, and a card titled "PR 1184 retry work" that doesn't
  // show it tells you nothing about what to type.
  const l2text = card.label
    ? `${card.name} · ${card.folder}`
    : (card.branch && card.branch !== card.folder ? `${card.folder} · ${card.branch}` : (card.folder || card.branch));
  // ── the right-hand slot of l2: the agent, the PR number, or both ─────────
  // WHERE THE PR NUMBER GOES, and why not the other two places it could have gone.
  //
  //   NOT THE TITLE. It is the most prominent line, but it is also the one with no spare
  //   room by construction: the filler dashes it would sit in are whatever a long session
  //   name did not use, so the number would appear on short names and vanish on long ones.
  //   It already carries the 1-9 jump digit too, and a card reading `1 api-fix … #1184` puts
  //   two unrelated numbers on one line, one of which is a keystroke.
  //   NOT l1. `twoCol` there clips the LEFT, and the left is the status label — the single
  //   most important word on the card. '⚠ interrupted' (13) plus '#12345 busy 12m' (15) plus
  //   a gap is 29 in a 28-column line, so the thing that would give way is the status.
  //   So: l2's right slot, which is empty on every card running the default agent.
  //
  // PRECEDENCE WHEN BOTH ARE PRESENT: show both. They are 5-8 characters each, neither is
  // derivable from anything else on the grid, and dropping either loses a whole fact. What
  // gives way is the left side — `worktree · branch` — and that is the right thing to lose,
  // because the PR number is a shorter name for the same identity the branch is there to
  // carry. A card that says `#1184` has told you which branch it is.
  //
  // THE NUMBER IS RIGHTMOST, always, so it lands in the same column whether or not an agent
  // shares the slot. Scanning nine cards for a PR number is the thing this exists for, and
  // a number that moves left by six characters on the one codex card is a number you have
  // to hunt for.
  //
  // MEASURED, because a label measured at full width going blind in a narrow one is this
  // repo's most repeated bug. Every line stays exactly CW+2 in all of it — `#12345` alone,
  // with `opencode` beside it, and against a 44-character branch — because twoCol clips the
  // LEFT and the number is on the right, so the number is the one thing that cannot be
  // truncated. twoCol's own floor is below anything reachable here: with `#12345` it holds
  // down to a 8-column slot and with `opencode #12345` down to 17, against the 28 this uses.
  const agentTag = card.agent && card.agent !== 'claude' ? card.agent : '';
  const prTag = card.pr ? `#${card.pr}` : '';
  const l2 = `│ ${padEndV(twoCol(l2text,
                                 [agentTag, prTag].filter(Boolean).join(' '), CW - 2), CW - 2)} │`;
  // A SUB-LEAD'S THIRD LINE IS ITS TEAM, not its last message. `◆ working · 4 workers · 1
  // needs you` is 35 columns and the status line holds 28, so the rollup takes the line the
  // quote had — decided by the owner over the alternatives (the count in the top rule, an
  // abbreviated status line). The message is one ⏎ away, on the sub-grid's first card.
  const l3 = card.workers?.total && !card.subHead
    ? `│ ${padEndV(rollupText(card.workers, CW - 2), CW - 2)} │`
    : `│ ${padEndV(card.msg ? `"${card.msg}"` : (card.attached ? '(attached)' : '…'), CW - 2)} │`;
  const bot = `╰${'─'.repeat(CW)}╯`;
  const wrap = (s, isTop) => selected
    ? `${C.bold}${color}${isTop ? C.rev : ''}${s}${C.unrev}${C.reset}`
    : `${srchWrap(color, hl)}${s}${C.reset}`;
  // The title is the label when there is one, so the session name is only on l2 then, as
  // its first word — and a card found BY its name must show where the name is.
  let t = top, s2 = l2;
  if (hl?.hit) {
    const from = 1 + 2 + num.length;                 // ╭, '─ ', the jump digit
    t = srchMark(top, from, 1 + title.length, hl.q, selected);
    if (card.label) s2 = srchMark(l2, 2, 2 + card.name.length, hl.q, false);
  }
  return [wrap(t, true), wrap(l1), wrap(s2), wrap(l3), wrap(bot)];
}
function newCardLines(selected) {
  const color = C.yellow;
  const top = `╭${clip('─ + new session ', CW)}${'─'.repeat(Math.max(0, CW - vis(clip('─ + new session ', CW))))}╮`;
  const mk = t => `│ ${padEndV(t, CW - 2)} │`;
  const bot = `╰${'─'.repeat(CW)}╯`;
  const lines = [top, mk('start a Claude session'), mk('in a checkout…'), mk(''), bot];
  const wrap = (s, isTop) => selected ? `${C.bold}${color}${isTop ? C.rev : ''}${s}${C.unrev}${C.reset}` : `${C.dim}${color}${s}${C.reset}`;
  return lines.map((s, i) => wrap(s, i === 0));
}
// a worktree that exists but has no live session — ⏎ jumps straight to naming one,
// skipping the checkout picker entirely (the worktree is already identified)
function freeCardLines(w, selected, idx, hl = null) {
  const color = w.removing ? C.yellow : C.grey;
  const num = idx >= 0 && idx < 9 ? `${idx + 1} ` : '';
  const title = clip(`─ ${num}${path.basename(w.path)} `, CW);
  const top = `╭${title}${'─'.repeat(Math.max(0, CW - vis(title)))}╮`;
  // THE CARD, NOT JUST THE BANNER. The removal now outlives the keystroke, so the user can
  // move around while it runs — and the one thing this card must never say in that minute
  // is FREE, which is what it said before the state existed. Yellow because it matches the
  // banner the confirmation used, and "deleting…" because the count of files is the reason
  // it is slow and the only useful thing to say while waiting.
  const l1 = `│ ${padEndV(w.removing ? '⋯ REMOVING' : '· FREE', CW - 2)} │`;
  const l2 = `│ ${padEndV(w.branch, CW - 2)} │`;
  const l3 = `│ ${padEndV(w.removing ? 'deleting the checkout…' : (w.task ? `"${w.task}"` : '(no session yet)'), CW - 2)} │`;
  const bot = `╰${'─'.repeat(CW)}╯`;
  const wrap = (s, isTop) => selected
    ? `${C.bold}${color}${isTop ? C.rev : ''}${s}${C.unrev}${C.reset}`
    : `${srchWrap(color, hl)}${s}${C.reset}`;
  return [wrap(top, true), wrap(l1), wrap(l2), wrap(l3), wrap(bot)];
}

// ── checkout discovery (for new session) ────────────────────────────────
const CFG_FILE = path.join(HOME, '.config', 'ghostfleet', 'checkouts');
const isRepo = p => { try { return fs.existsSync(path.join(p, '.git')); } catch { return false; } };
// A MAIN checkout, as opposed to a linked worktree: git gives a worktree a .git FILE
// (`gitdir: …`) and a real clone a .git DIRECTORY. No subprocess, and exact for the one
// distinction mainRepo() needs — "is this the checkout master lives in, or a leaf".
const isMainCheckout = p => { try { return fs.statSync(path.join(p, '.git')).isDirectory(); } catch { return false; } };
// e.g. "myapp-v2" -> "myapp", "api" -> "api", "api-2" -> "api"
const Zbase = Z.replace(/[-_ ]?v?\d+$/i, '') || Z;

const nameRoots = [...new Set([process.env.CLAUDE_FLEET_ROOT || '', path.join(HOME, Z), path.join(HOME, Zbase)].filter(Boolean))];
const cwdRoots = [...new Set([process.cwd(), path.dirname(process.cwd())])];
function discoverRoots() { return [...new Set([...nameRoots, ...cwdRoots])]; }

function collectRepos(roots) {
  const out = [];
  for (const root of roots) {
    if (isRepo(root)) out.push(root);
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const p = path.join(root, e.name);
      if (isRepo(p)) out.push(p);
    }
  }
  return [...new Set(out)].sort();
}

// A project registered with `fleet-project add <repo>` (path = the repo itself, not
// a container folder) has CLAUDE_FLEET_ROOT pointing AT the repo, one level DEEPER
// than where fleet-spawn actually creates worktree siblings (the repo's own parent).
// collectRepos() then only ever finds the main repo itself, never its worktrees. Ask
// git directly for the truth instead of guessing a directory to scan — this is exact
// regardless of which registration convention was used, and it's the same source
// fleet-worktrees/fleet-spawn already trust.
function worktreesOf(repoPath) {
  try {
    let out = execFileSync('git', ['-C', repoPath, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    // A REMOVAL THAT DIED HALF WAY leaves the directory gone and the administrative entry
    // behind, and git reports exactly that: `prunable gitdir file points to non-existent
    // location` (measured). Pruning THEN, and only then, is what makes "let the child
    // finish detached" safe to choose over "refuse to exit" — the cost of a grid that dies
    // mid-removal is one entry that the next read of this list clears. `git worktree prune`
    // is idempotent and silent with nothing to do, but it is still a write, so it does not
    // run on every 1.2s poll: no prunable line, no extra process.
    if (/^prunable /m.test(out)) {
      try {
        execFileSync('git', ['-C', repoPath, 'worktree', 'prune'], { stdio: 'ignore' });
        out = execFileSync('git', ['-C', repoPath, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {}
    }
    return out.split('\n\n').filter(Boolean).map(block => {
      const wt = /^worktree (.+)$/m.exec(block)?.[1];
      const br = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
      return wt ? { path: wt, branch: br || '(detached)' } : null;
    }).filter(Boolean);
  } catch { return []; }
}
// The project's own main checkout — the same three steps enter_master walks in
// bin/ghostfleet (<root>/<name>, else a child repo, else the root itself), so this
// agrees with whichever checkout the master session actually opened. Both registration
// conventions land here; docs/OPERATIONS.md, "Two ways to register a project", is the
// write-up of what each one costs.
//
// TWO CAVEATS THE OLD COMMENT PAPERED OVER:
//
//   Step 2 is enter_master's `$PROJECT_ROOT/$PROJECT` only when CLAUDE_FLEET_SCOPE is
//   set. Every real caller sets it (bin/ghostfleet, fleet-serve.mjs, fleet-dispatch.mjs),
//   but the fallback is SOCKET-derived, and a non-work profile's socket carries its
//   profile: `cf-personal-scratch` gives Z = `personal-scratch`, which is not a
//   directory anybody has. So a hand-run `fleet-grid.mjs cf-personal-scratch --plain`
//   — the documented way to exercise this path without the TUI — skips step 2 entirely
//   and lands on step 3. That is exactly why step 3 has to be safe rather than lucky.
//
//   Step 3 was "whatever readdir yields first", and readdir order is not a preference.
//   A LINKED WORKTREE has a .git of its own, so on a container root it came back as the
//   project's main checkout — and then fleet-spawn, run there, correctly refused to
//   spawn a worker from inside a worktree. Prefer a real checkout (a .git DIRECTORY; a
//   worktree's is a .git file pointing elsewhere) and sort, so the answer is the same
//   one twice. A worktree is still returned when it is genuinely all there is —
//   answering nothing would break the projects that already work this way.
function mainRepo() {
  const root = process.env.CLAUDE_FLEET_ROOT || '';
  if (!root) return '';
  if (isRepo(root)) return root;
  const named = path.join(root, Z);
  if (isRepo(named)) return named;
  try {
    const kids = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => path.join(root, e.name))
      .filter(isRepo).sort();
    return kids.find(isMainCheckout) || kids[0] || root;
  } catch {}
  return root;
}
// ── the PR number for a branch, and the two things it must never do ──────
// A working session's most useful single fact is its PR number, and until now the only
// place it appeared was inside `msg` — the last assistant line, which changes every turn.
// A card built from that text would GAIN AND LOSE the number as the agent talks, and would
// show a stray issue reference as a PR. So the number comes from the same place
// fleet-merged already resolves branches to PR state.
//
// IT NEVER TOUCHES THE NETWORK ON THIS PATH. `--cached` is pure file I/O and refuses to
// fetch (see fleet-merged's header); this runs inside a repaint that happens every couple of
// seconds, and a gh call there would freeze the TUI on a slow connection. A card with no
// number is a fine card. A grid that hangs is not.
//   ONE CALL PER DRAW, not one per card: measured at 20.5 ms a call, nine cards would add
// 184 ms to every repaint and one adds 20 ms. mainRepo() is what it asks about, because that
// function already answers "which checkout is this project" for the container-directory
// layout where CLAUDE_FLEET_ROOT is not itself a repo.
//
// AND SOMETHING HAS TO FILL THE CACHE, or --cached answers nothing forever and the feature
// only works after you happen to visit the worktrees screen. So a refresh is fired into the
// BACKGROUND — detached, unref'd, never awaited — and `--warm` takes a lock, so firing one
// per repaint still causes exactly one gh call. Throttled here as well, because the honest
// cost of a no-op warm is still a process.
const MERGED_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-merged');
let prWarmedAt = 0;
// THE DEFAULT BRANCH IS NOT A PR, and this is not a hypothetical. Found on the live fleet
// the hour this was written: the lead's card sits on `main` and came back as #1, because the
// very first PR in this repo was opened FROM main INTO main. A session on the default branch
// has no PR of its own by construction — you do not open one from main to main — so any row
// keyed on it is a fork's PR or somebody's early mistake, and neither is this session's work.
//   Read from `refs/remotes/origin/HEAD`, which is a local ref: no network, and it is right
// on a repo whose default is neither of the two obvious names. Memoised because it does not
// change while the grid is open. When it is not set locally the fallback drops both common
// names rather than guessing one, since a wrong number on a lead card is the failure being
// fixed and an absent one is merely the status quo.
const defBranchCache = new Map();
function defaultBranch(repo) {
  if (defBranchCache.has(repo)) return defBranchCache.get(repo);
  let out = '';
  try {
    out = execFileSync('git', ['-C', repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/^origin\//, '');
  } catch {}
  defBranchCache.set(repo, out);
  return out;
}
function prNumbers() {
  const repo = mainRepo();
  if (!repo) return new Map();
  const m = new Map();
  try {
    const out = execFileSync(MERGED_BIN, ['--prs', '--cached', repo],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    for (const line of out.split('\n')) {
      const [branch, num, state] = line.split('\x1f');
      // A number is required and is checked as DIGITS: a truncated cache line would
      // otherwise put NaN on a card, and `#NaN` is worse than no number at all.
      if (!branch || !/^\d+$/.test(num || '')) continue;
      // OPEN WINS. A branch can carry more than one PR over its life — reopened, or a
      // branch name reused — and the one a live session is working on is the open one.
      if (!m.has(branch) || state === 'OPEN') m.set(branch, num);
    }
    // Dropped from the MAP rather than checked at the call site, so "this branch's own PR"
    // has one definition and the card does not have to know the rule.
    const def = defaultBranch(repo);
    if (def) m.delete(def); else { m.delete('main'); m.delete('master'); }
  } catch { /* no gh, no cache, no repo: no numbers, and the card is unchanged */ }
  const now = Date.now();
  if (now - prWarmedAt > 60000) {
    prWarmedAt = now;
    try { spawn(MERGED_BIN, ['--warm', repo], { detached: true, stdio: 'ignore' }).unref(); } catch {}
  }
  return m;
}
// what a worktree was spun up for, from the manifest fleet-spawn writes (keyed by path)
function manifestTask(wtPath) {
  try {
    for (const line of fs.readFileSync(path.join(FLEET_DIR, `${SOCK}.manifest.tsv`), 'utf8').split('\n')) {
      const [w, , , task] = line.split('\t');
      if (w === wtPath) return (task && task !== '-') ? task : '';
    }
  } catch {}
  return '';
}
// Worktrees of THIS project with no live session on them — shown as their own cards
// (see buildItems) so reusing one doesn't require going through `n`'s checkout picker
// first. Excludes the main checkout itself: that's master's slot, never a free card
// (same convention as fleet-spawn's free_worktrees, which also skips the first entry).
function freeWorktrees() {
  const repo = mainRepo();
  if (!repo) return [];
  const all = worktreesOf(repo);
  if (all.length < 2) return [];
  const liveCwds = tmuxList().map(s => s.cwd).filter(Boolean);
  const cands = all.filter(w => w.path !== repo && !liveCwds.some(c => c === w.path || c.startsWith(w.path + '/')));
  // ...AND NOBODY ELSE IS IN IT EITHER. tmuxList() is this fleet's socket; a session of
  // another fleet working the same repo, or a process outside tmux, is invisible to it, so
  // such a tree used to be drawn as a FREE card that ⏎ would start a second session in and x
  // would delete. lib/occupants.mjs asks the whole machine; free mode leaves tabs out, as
  // fleet-worktrees does.
  const taken = occupiedFree(cands.map(w => w.path));
  return cands
    .filter(w => !taken.has(w.path))
    // `removing` rides along with the row rather than being looked up by each renderer,
    // so the card, --json and --plain cannot disagree about which worktree is busy. A
    // worktree mid-removal stays IN this list: git still lists it until the removal
    // finishes, and dropping it here would make the card vanish and reappear — or, worse,
    // read "· FREE" while its files are being deleted.
    .map(w => ({ path: w.path, branch: w.branch, task: manifestTask(w.path), removing: isRemoving(w.path) }));
}

// One process listing costs a few hundred milliseconds and buildItems() runs four times a
// second, so the TUI keeps the last answer for a few seconds and refreshes it in the
// background through bin/fleet-occupants.mjs (the same module's answer). The FIRST answer
// for a set of trees is asked synchronously — before it there is nothing to draw from, and
// drawing them FREE until told otherwise is the lie this exists to stop. --plain and --json
// are one read each, so they always take that first, synchronous path.
const OCC_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-occupants.mjs');
const OCC_TTL_MS = 3000;
let occCache = { key: '', at: 0, taken: null, inflight: false };
function occupiedFree(paths) {
  if (!paths.length) return new Map();
  const key = paths.join('\n');
  if (occCache.key !== key || !occCache.taken) {
    const taken = new Map();
    for (const r of occupants(paths, { free: true })) taken.set(r.path, r.reason);
    occCache = { key, at: Date.now(), taken, inflight: false };
    return taken;
  }
  if (Date.now() - occCache.at > OCC_TTL_MS && !occCache.inflight) {
    occCache.inflight = true;
    execFile(process.execPath, [OCC_CLI, '--free', '--', ...paths], { encoding: 'utf8', timeout: 20000 }, (err, so) => {
      const code = err ? err.code : 0;
      const taken = new Map();
      if (code === 0 || code === 1) {
        for (const line of `${so || ''}`.split('\n')) { const f = line.split('\t'); if (f[0]) taken.set(f[0], f[3] || 'in use'); }
      } else {
        for (const p of paths) taken.set(p, 'could not run the occupancy check');   // fail closed
      }
      if (occCache.key === key) occCache = { key, at: Date.now(), taken, inflight: false };
    });
  }
  return occCache.taken;
}

// ── worktrees: create · remove ────────────────────────────────────────────
// The repo's current branch — the default base a new worktree's branch is cut from,
// shown on the form so "from" is never a mystery you have to go and look up.
function currentBranch(repo) {
  try {
    return execFileSync('git', ['-C', repo, 'symbolic-ref', '--quiet', '--short', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'HEAD';
  } catch { return 'HEAD'; }
}
// WHICH LINES OF A REFUSAL THE FORM SHOWS. This kept `.pop()` — the LAST line — and
// fleet-spawn's refusals are paragraphs that build to their point. The nested-worktree
// one is nine lines ending in "Override deliberately with CLAUDE_FLEET_ALLOW_NESTED=1",
// so the form displayed the single thing you should not do and threw away both commands
// that actually fix it, including "Really want another worker? Run it from the main
// checkout". A form that only ever offers the escape hatch teaches the escape hatch.
//
// So: drop blanks and each line's leading indent, drop the escape-hatch lines outright
// (an override is never a form's advice — it is what you reach for after reading the
// advice and disagreeing), and keep the first few of what's left. Front-loaded rather
// than tail-loaded because these messages lead with what went wrong and then say what
// to do about it; the last lines are the footnotes.
//
// Pure on purpose — no width, no colour, no HOME — so the suite can lift it out and
// feed it a real refusal. Clipping and padding belong to the renderer.
function spawnFailLines(raw, max = 6) {
  const lines = String(raw || '').split('\n')
    .map(l => l.replace(/\s+$/, '').replace(/^\s+/, ''))
    .filter(Boolean)
    .map(l => l.replace(/^fleet-spawn:\s*/, ''))
    .filter(l => !/^Override deliberately\b/i.test(l));
  return lines.length ? lines.slice(0, max) : ['fleet-spawn failed'];
}
// The rows renderNewWorktree spends on that message, ALWAYS — see the block there.
// Same number as the cap above, kept adjacent to it because the two only make sense
// together: keeping lines the form has no room to draw would be a silent truncation,
// and reserving rows nothing can fill would be dead space above the footer.
const WT_MSG_ROWS = 6;
// Create a worktree AND start a session in it, by handing the whole job to
// bin/fleet-spawn (same pattern as doRename -> fleet-rename). Not laziness: spawn
// already resolves the base ref against its upstream so a new branch doesn't start
// stale, symlinks node_modules in, records the manifest and the agent marker, and
// routes the session onto the OWNING project's socket. A second copy of all that
// here would be a second thing to keep right, and the two would drift.
//   fleet-spawn finds the repo from $PWD, so it has to RUN in the main checkout: the
// control plane's cwd is wherever ghostfleet was launched from, usually elsewhere.
function createWorktree({ name, branch, from, agent }) {
  const repo = mainRepo();
  if (!repo) return { ok: false, msg: 'no git checkout found for this project' };
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-spawn');
  // -s, not just the env var: fleet-spawn prefers $TMUX over $CLAUDE_FLEET_SOCK (a
  // --resume'd Claude can hold a stale one), and $TMUX is INHERITED — so a control plane
  // launched from inside some other fleet session handed this repo's worker to THAT
  // fleet. Seen live under vhs while recording the demo: the create succeeded, the
  // session was real, and the grid drew the new worktree as "· FREE — no session yet"
  // because it was sitting on a socket this grid never reads.
  const args = [name, '--new', '-s', SOCK];
  if (branch) args.push('--branch', branch);
  if (from) args.push('--from', from);
  if (agent) args.push('--agent', agent);
  let stdout = '';
  try {
    stdout = execFileSync(bin, args, {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      // fleet-agent has to be findable for a non-claude agent, and a tmux server born
      // outside a login shell need not carry ~/.local/bin on PATH.
      env: { ...process.env, CLAUDE_FLEET_SOCK: SOCK, PATH: `${path.dirname(bin)}:${process.env.PATH || ''}` },
    });
  } catch (e) {
    return { ok: false, msg: spawnFailLines(`${e.stderr || ''}\n${e.stdout || ''}`).join('\n') };
  }
  // spawn settles name collisions itself (name~2, …), so attach the session it says
  // it STARTED, not the one we asked for — attaching the wrong one would be silent.
  const started = /started '([^']+)'/.exec(stdout)?.[1] || name;
  return { ok: true, session: started };
}
// Remove a free worktree's checkout. The BRANCH is left alone on purpose: a worktree
// is a working copy, and deleting someone's branch because they tidied up a folder
// is not a thing you can undo. git refuses on a dirty tree — that refusal is the
// message the caller shows, and forcing past it is a different, deliberate keystroke.
// THE MESSAGE, kept as a pure function of (stderr, path) when the removal became
// asynchronous — because it is the part with the scars and the part a rewrite quietly
// loses. git names the worktree by its FULL path, which on a real checkout is long enough
// to push the actual reason off the end of the line (measured: 198 characters for a dirty
// tree under this scratch dir); the first cut of this showed half a path and nothing else.
// The card already says WHICH worktree this is, so what belongs here is why git said no,
// and that `f` is the answer to "use --force".
//   Pure so the suite can drive it with real git stderr — see the --wt-remove-msg mode at
// the bottom of this file, which exists for the same reason --plain does.
function removeFailMsg(stderr, wtPath) {
  const raw = `${stderr || ''}`.trim().split('\n').filter(Boolean).pop() || 'git worktree remove failed';
  return raw
    .replace(/^fatal:\s*/, '')
    .replaceAll(wtPath, path.basename(wtPath))
    .replaceAll(HOME, '~')
    .replace(/,?\s*use --force to delete it\.?$/, '');
}

// ── a removal in flight is FLEET STATE, not a variable in one process ────────
// `git worktree remove` on a real checkout — one with a true node_modules rather than the
// symlink fleet-spawn makes — is tens of thousands of files and takes the better part of a
// minute. It used to run synchronously here, which froze the whole TUI: the banner said
// "this can take a minute" and then no key, no poll and no redraw answered for that
// minute. Reported as "the app froze and then it deleted it".
//
// The marker is a FILE, next to .parked/.sched/.agent and namespaced by socket the same
// way, rather than a Map in this process. Three readers need this state and only one of
// them is us: this grid's own 1.2s poll, `--json`/`--plain` (which is another process
// entirely, and how the suite can see it at all), and a SECOND grid on the same fleet —
// the stack screen and the phone both read this fleet, and a worktree that looks FREE in
// one pane while it is being deleted in another is exactly the lie the card must not tell.
// It carries the pid so a marker left behind by a grid that died can be told from a live
// removal, which is the only way "still going" and "gave up half way" are distinguishable
// from the outside.
function removingFile(wtPath) { return path.join(FLEET_DIR, `${SOCK}.${path.basename(wtPath)}.removing`); }
function markRemoving(wtPath, force) {
  try {
    fs.mkdirSync(FLEET_DIR, { recursive: true });
    fs.writeFileSync(removingFile(wtPath), JSON.stringify({ pid: process.pid, at: Math.floor(Date.now() / 1000), force: !!force }));
  } catch {}
}
function clearRemoving(wtPath) { try { fs.unlinkSync(removingFile(wtPath)); } catch {} }
// A marker whose writer is gone is not a removal, and leaving it would strand the card in
// a state nothing can clear. `kill(pid, 0)` is the liveness test the rest of the fleet uses
// (fleet-event.sh's nudge lock does the same with `kill -0`); a marker we cannot parse is
// treated the same way as a dead one, since a state nobody can read is not a state.
// A SURVIVING REMOVAL OUTLIVES ITS MARKER'S OWNER, which is the cost of letting the child
// finish: the file is written here and cleared by the callback, and if the grid leaves
// first there is no callback. isRemoving() drops a stale marker whenever something asks
// about that worktree — but once the worktree is gone nothing asks again, so the file would
// sit in the fleet dir forever. One readdir at startup closes that, and only at startup:
// buildItems() runs four times a second and this is a write.
function sweepRemovingMarkers() {
  let names = [];
  try { names = fs.readdirSync(FLEET_DIR); } catch { return; }
  const prefix = `${SOCK}.`;
  for (const n of names) {
    if (!n.startsWith(prefix) || !n.endsWith('.removing')) continue;
    let m;
    try { m = JSON.parse(fs.readFileSync(path.join(FLEET_DIR, n), 'utf8')); } catch { m = null; }
    const pid = Number(m && m.pid);
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); continue; } catch {}      // its grid is still there
    }
    try { fs.unlinkSync(path.join(FLEET_DIR, n)); } catch {}
  }
}
function isRemoving(wtPath) {
  let m;
  try { m = JSON.parse(fs.readFileSync(removingFile(wtPath), 'utf8')); } catch { return false; }
  const pid = Number(m && m.pid);
  if (Number.isInteger(pid) && pid > 0) {
    try { process.kill(pid, 0); return true; } catch {}
  }
  clearRemoving(wtPath);                    // stale: its grid is gone
  return false;
}

// ── remove a free worktree's checkout, asynchronously ────────────────────────
// The BRANCH is left alone on purpose: a worktree is a working copy, and deleting
// someone's branch because they tidied up a folder is not a thing you can undo. git
// refuses on a dirty tree — that refusal is the message the caller shows, and forcing past
// it is a different, deliberate keystroke.
//
// IT OUTLIVES THE SCREEN, and that took a measurement to get right. Pressing ` while a
// removal runs must not abort it half way — the user asked for the worktree to go — and the
// alternative (refusing to leave until git finishes) was rejected because ⌃C and ` have to
// answer in a TUI, and trapping someone behind a minute of git on a slow disk is worse than
// anything it protects against.
//
// `detached: true` + unref() is NOT enough, which is the part worth writing down: the grid
// runs in a tmux pane, and when the pane's process exits the pane dies and its session
// takes a SIGHUP. Measured with a ticking child three ways — detached with pipes, detached
// with no stdio at all, and detached under `nohup` — the first two stop the instant the
// pane closes and only the third keeps going. So SIGHUP is the killer and the pipes are
// irrelevant, which is lucky: stderr stays a pipe and the refusal message still arrives
// while the grid is alive to show it.
//   nohup is invoked with an argv array rather than a shell string on purpose. A worktree
// path can contain a space, and `sh -c "trap '' HUP; exec git …"` would need that path
// quoted into a shell line — a quoting bug there deletes the wrong directory. If nohup is
// somehow missing, the removal still runs (see the fallback below) and merely reverts to
// dying with the pane, which is the recoverable case rather than a broken one.
//
// AND IT IS RECOVERABLE ANYWAY, because a SIGKILL is not survivable by any of this: a
// removal cut off half way leaves the directory gone and the administrative entry behind,
// git reports that entry as `prunable`, and worktreesOf() prunes exactly then. Re-running a
// removal whose directory is already gone also succeeds silently (measured, git 2.55). So
// the worst case is one stale entry and one stale marker, both cleared by the next read.
// THE GATE x AND f BOTH PASS, asked fresh at the moment of removal rather than read from the
// card: the card's FREE was this fleet's opinion a moment ago, and the question is whether
// ANYONE — another fleet's session, a process outside tmux — is standing in the tree now.
// lib/occupants.mjs, through its CLI so the TUI keeps answering keys while lsof runs. Not in
// free mode: a tab's shell would lose its cwd as surely as a worker would. `kept` is how the
// caller tells this refusal from git's: forcing past git is a keystroke (`f`), forcing past
// this is not on offer, so it must not reopen the prompt in force mode.
//   `--wt-remove-gate <path>` at the bottom of this file runs exactly this, for the suite.
function removeGate(wtPath, done) {
  execFile(process.execPath, [OCC_CLI, '--', wtPath], { encoding: 'utf8', timeout: 20000 }, (err, so) => {
    const code = err ? err.code : 0;
    if (code === 0) return done(null);
    if (code === 1) return done(`${so || ''}`.split('\n')[0].split('\t')[3] || 'someone is standing in it');
    done(`could not run the occupancy check (${err && (err.code ?? err.message)}), so it is kept`);
  });
}
function beginRemoveWorktree(wtPath, force, done) {
  const repo = mainRepo();
  if (!repo) return done({ ok: false, msg: 'no git checkout found for this project' });
  markRemoving(wtPath, force);
  removeGate(wtPath, (why) => {
    if (why) { clearRemoving(wtPath); return done({ ok: false, kept: true, msg: `keep ${path.basename(wtPath)} — ${why}` }); }
    runRemoveWorktree(repo, wtPath, force, done);
  });
}
function runRemoveWorktree(repo, wtPath, force, done) {
  const gitArgv = ['git', '-C', repo, 'worktree', 'remove', ...(force ? ['--force'] : []), wtPath];
  const opts = { encoding: 'utf8', detached: true };
  const finished = (err, _so, se) => {
    clearRemoving(wtPath);
    done(err ? { ok: false, msg: removeFailMsg(se, wtPath) } : { ok: true });
  };
  // THE FALLBACK HAS TO LIVE IN THE CALLBACK, not in a try/catch, and that distinction is
  // the whole reason this is written out: a missing BINARY is not a thrown error from
  // execFile, it is an ENOENT delivered asynchronously. A try/catch around it can never
  // fire, so the first cut of this would have reported "git worktree remove failed" on any
  // machine without nohup while never running git at all — a removal that silently does
  // nothing, which is worse than the freeze.
  //   err.code is the discriminator: a STRING ('ENOENT') for a spawn that never happened, a
  // NUMBER for a git that ran and exited non-zero. So only the first retries, and a missing
  // git falls through the retry and is reported.
  const start = (useNohup) => {
    const child = useNohup
      ? execFile('nohup', gitArgv, opts, (err, so, se) => {
          if (err && err.code === 'ENOENT') { start(false); return; }   // no nohup here
          finished(err, so, se);
        })
      : execFile(gitArgv[0], gitArgv.slice(1), opts, finished);
    child.unref();
    return child;
  };
  try { return start(true); }
  catch (e) { clearRemoving(wtPath); return done({ ok: false, msg: removeFailMsg(e.message, wtPath) }); }
}

function discoverCheckouts() {
  // 1) explicit config wins: ~/.config/ghostfleet/checkouts, one path per line
  try {
    const paths = fs.readFileSync(CFG_FILE, 'utf8').split('\n')
      .map(s => s.trim()).filter(s => s && !s.startsWith('#'))
      .map(p => p.startsWith('~') ? path.join(HOME, p.slice(1)) : p)
      .filter(p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
    if (paths.length) return [...new Set(paths)].sort();
  } catch {}
  // 2) prefer project-name roots (~/<session>, ~/<session sans version suffix>)
  const named = collectRepos(nameRoots);
  if (named.length) {
    // pull in each found repo's OWN worktrees too (fleet-spawn siblings live in its
    // parent, which a single-repo-style project registration never scans into)
    const withWorktrees = new Set(named);
    for (const repo of named) for (const wt of worktreesOf(repo)) withWorktrees.add(wt.path);
    return [...withWorktrees].sort();
  }
  // 3) fall back to the pane's cwd + its parent
  return collectRepos(cwdRoots);
}

// ── terminal / screen ─────────────────────────────────────────────────────
let ttyFd; try { ttyFd = fs.openSync('/dev/tty', 'w'); } catch { ttyFd = 2; }
const tty = fs.createWriteStream(null, { fd: ttyFd });
function W() { return process.stderr.columns || 80; }
function H() { return process.stderr.rows || 24; }
function out(s) { tty.write(s); }

let mode = 'grid';           // 'grid' | 'picker' | 'nameprompt' | 'agentpick' | 'rename' | 'schedule' | 'newwt'
let sel = 0;                 // selection index in grid
let cards = [];
let items = [];              // grid items: cards + {new:true}
let checkouts = [];
let pickSel = 0;
let pickFresh = false;       // picker opened via N (fresh parallel) vs n (resume)
let nameCwd = '';            // checkout chosen in the picker, awaiting a session name
let nameInput = '';          // editable, pre-filled with the checkout's basename
let parked = [];             // that checkout's asleep + exited sessions, offered on the name screen
let parkSel = -1;            // -1 = the name field has focus; 0.. = a row of `parked`
let agentSel = 0;            // selection on the agent screen (only shown if >1 installed)
// Resuming an already-known worktree needs no naming step — that's only for the
// explicit "+ new session" flow. Attach straight in with the worktree's own name.
function freeWtChoice(w) { return `new${US}${w.path}${US}${path.basename(w.path)}`; }
// Opening a FREE card hands the tree out, so it is asked again now rather than trusted from
// a card drawn up to a few seconds ago (occupiedFree's cache). null = refused, said on the
// message line.
function freeWtOpen(w) {
  const r = occupants([w.path], { free: true })[0];
  if (!r) return freeWtChoice(w);
  wtRmMsg = `'${path.basename(w.path)}' is in use — ${r.reason}`;
  occCache.at = 0;                       // and redraw the cards from a fresh answer
  return null;
}
let confirmKill = null;      // session name awaiting kill confirmation
// R: the lost cards to reopen, in the order the grid draws them, while the ask is up.
// Taken when R is pressed and not re-read on y, so what is reopened is what was asked about.
let confirmReopen = null;
let schedFor = null;         // session name being scheduled
let schedInput = '';         // typed "<time> | <message>" buffer
let timer;                   // refresh interval (session grid / projects)
let selInit = false;         // apply --select preselect exactly once (first build)
// ── the SUB-GRID ─────────────────────────────────────────────────────────────
// '' = the top grid. Otherwise the sub-lead whose grid is drawn: itself first, then only
// its workers. ⏎ on a sub-lead's card enters it; ` (or q) goes back up — one level, to
// the top grid with that sub-lead selected, not out of the project.
let SUB = SUB_ARG;
// Attaching from a sub-grid leaves this process; the control plane then re-runs the grid
// with --select <session>. This one-line file is how the next grid knows the session was
// entered from a sub-grid, so detaching lands you back in it rather than at the top.
function subMemFile() { return path.join(FLEET_DIR, `${SOCK}.grid-sub`); }
// A search is about the cards it was typed against; a different grid ends it.
function enterSub(name) { SUB = name; sel = 0; srchQ = null; buildItems(); }
function leaveSub() {
  const was = SUB; SUB = ''; srchQ = null; buildItems();
  const i = items.findIndex(it => it.card && it.card.name === was);
  sel = i >= 0 ? i : 0;
}
// What ⏎ / a digit / a click does to a card: a sub-lead's card on the top grid opens its
// sub-grid; everything else attaches. Returns the choice to finish with, or null.
// ⏎ ON A LOST CARD REOPENS IT, THEN ATTACHES. It is not done in bin/ghostfleet's attach
// path the way a wake is, because that path has nothing to read: an asleep session leaves a
// marker holding its id, and a lost one leaves only its record. The reopen is
// fleet-restart's own, so there is ONE way back for a dead session whether it is typed or
// pressed: its own conversation by id, in its recorded cwd, as its recorded agent, and
// never "the newest conversation in this folder".
function reopenLost(name) {
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-restart');
  try {
    execFileSync(bin, ['-s', SOCK, '--reopen', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CLAUDE_FLEET_DIR: FLEET_DIR }, timeout: 20000 });
    return true;
  } catch (e) {
    wtRmMsg = `could not reopen '${name}': ${String(e.stderr || e.message || '').trim().replace(/^fleet-restart: /, '')}`;
    return false;
  }
}
// R, THE WHOLE FLEET BACK AFTER A REBOOT, and nothing more than ⏎ on each card in turn:
// the same fleet-restart --reopen, so each session comes back on its own conversation by
// id, never "the newest in this folder". One at a time, in the order the grid draws them:
// reopenLost waits for its fleet-restart, so the next starts only once the last has its
// pane, and a fleet of twelve does not start twelve agents in the same second. Nothing
// does this by itself after a reboot; it is a key, behind a y.
function reopenAllLost(names) {
  let ok = 0;
  const failed = [];
  for (const [i, name] of names.entries()) {
    // Each reopen waits for its fleet-restart, so the screen says which one it is on: a
    // terminal write is synchronous, and without it twelve reopens are a frozen grid.
    wtRmMsg = `reopening ${i + 1} of ${names.length}: ${name}…`; render();
    wtRmMsg = '';
    if (reopenLost(name)) ok++; else failed.push(wtRmMsg || `could not reopen '${name}'`);
  }
  wtRmMsg = `reopened ${ok} of ${names.length} lost session${names.length === 1 ? '' : 's'}` +
    (failed.length ? ` — ${failed.join('; ')}` : '');
  return ok;
}
function cardChoice(card) {
  if (card.lost && !reopenLost(card.name)) return null;
  if (!SUB && card.workers?.total && !card.subHead) { enterSub(card.name); return null; }
  if (SUB) { try { fs.writeFileSync(subMemFile(), SUB + '\n'); } catch {} }
  return `attach${US}${card.name}`;
}
let gSettings = false;       // per-session settings page open (auto-nudge)
let gSetSel = 0;             // selected row on the per-session settings page
let renameOld = null;        // session being renamed (from the settings page's 'r')
let renameInput = '';        // editable, pre-filled with the current name
let renameMsg = '';          // error from the last attempt, shown until you retype
let wtFields = null;         // { name, branch, from, agent } while the new-worktree form is open
let wtSel = 0;               // selected field on that form
let wtMsg = '';              // what fleet-spawn complained about last time (may be several lines)
let wtBusy = false;          // mid-create — a fetch + a session boot is not instant
let confirmWt = null;        // { path, branch, msg, force } — free worktree awaiting removal
// A removal's OUTCOME, which now arrives after the keystroke that asked for it and so has
// nowhere else to land. Deliberately NOT named wtMsg: that one belongs to the new-worktree
// FORM and is rendered as its own multi-line block, and one name for two unrelated messages
// is how a refusal ends up on the wrong screen. (It was, for one edit — the declaration
// collided and node refused to parse the file, which is the good version of that mistake.)
//   Cleared by the next key, the way the stack screen clears sMsg: a refusal has to stay on
// screen long enough to read, and the 1.2s poll must not wipe it.
let wtRmMsg = '';
let labelFor = null;         // session being labelled (from the settings page's 'l')
let labelInput = '';         // editable, pre-filled with the current label
// ── `/` FINDS AN AGENT, the way less and vim do ──────────────────────────────
// Two steps, because the typing step has to own every letter: `n` is in `billing-svc`,
// and a search where n jumps instead of typing cannot find half the fleet. So: `/` opens
// the prompt and every printable key goes into the query (the cursor follows the first
// match as you type); ⏎ locks it, and only THEN are n / N next / previous and ⏎ opens.
// Esc clears it from either step. Matching lives in lib/grid-search.mjs.
//   The card verbs (p, x, s, t …) stay inert for as long as a search is up, in both
// steps — a query typed into what turns out to be the locked step must not pause or kill
// whatever the cursor happens to sit on.
let gTop = null, pTop = null;   // the first card row on screen, for the grid and for Projects (drawCards)
let srchQ = null;            // null = no search; otherwise the query ('' just after `/`)
let srchTyping = false;      // true = keys type into the query; false = locked, n/N/⏎ act
function srchMatches() { return srchQ ? matchIndices(items, srchQ, it => it.card) : []; }
// The cursor goes to the first match on every keystroke, and nowhere when nothing
// matches — the card you were on is a better place to be left than the top of the grid.
function srchFirst() { const m = srchMatches(); if (m.length) sel = m[0]; }

// Rename BOTH the tmux session and its worktree folder (git worktree move), so the
// two never drift apart — a session named "x" always sitting in a folder named "x"
// is the invariant the rest of the grid (and fleet-spawn) relies on. Shells out to
// bin/fleet-rename (same pattern as pauseSession -> bin/fleet-pause below) rather
// than duplicating the git/tmux/marker-migration logic here. That includes the state
// record: this file used to patch it itself, which is why a rename from the grid kept
// its transcript and the same rename from the CLI, MCP or phone did not.
function doRename(oldName, newName) {
  newName = newName.trim();
  if (!newName || newName === oldName) return { ok: false, msg: 'unchanged' };
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-rename');
  try {
    execFileSync(bin, ['-s', SOCK, oldName, newName], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const msg = (e.stderr || e.stdout || e.message || '').toString().trim().split('\n').pop();
    return { ok: false, msg: (msg || 'rename failed').replace(/^fleet-rename: /, '').slice(0, 100) };
  }
  return { ok: true };
}
function buildItems() {
  if (!selInit && !SUB) {
    // Back from a session: re-open the sub-grid it was entered from, and a sub-worker's
    // own sub-grid always — it has no card on the top grid to land on.
    let mem = '';
    try { mem = fs.readFileSync(subMemFile(), 'utf8').trim(); fs.unlinkSync(subMemFile()); } catch {}
    if (SELECT) {
      const p = parentOf(SELECT);
      if (p && p !== SELECT) SUB = p;
      else if (mem && mem === SELECT) SUB = mem;
    }
  }
  cards = gather({ sub: SUB });
  // The sub-lead went away under us (stopped, renamed): fall back to the top grid rather
  // than draw an empty screen with a name on it.
  if (SUB && !cards.length) { SUB = ''; cards = gather(); }
  // A sub-grid is the team and nothing else: a free worktree or `+ new` there would start
  // a TOP-level worker from inside somebody's sub-grid.
  const free = SUB ? [] : freeWorktrees();
  items = [...cards.map(c => ({ card: c })), ...free.map(w => ({ freeWt: w })), ...(SUB ? [] : [{ newCard: true }])];
  if (!selInit) {            // first build: land on the session we just came back from
    selInit = true;
    if (SELECT) { const i = items.findIndex(it => it.card && it.card.name === SELECT); if (i >= 0) sel = i; }
  }
  if (sel >= items.length) sel = items.length - 1;
  if (sel < 0) sel = 0;
}

function cols() { return Math.max(1, Math.floor(W() / (CW + 3))); }

// ── THE CARD SCREENS' FRAME: never taller or wider than the terminal ────────────────────────
// The grid and the Projects screen drew every row of cards they had, six lines each, and a key help
// that wrapped. One line past the bottom scrolls the terminal, so from twenty-odd sessions up the
// header was gone and the first row of cards was cut. And every redraw scrolled again: it paints from
// the top over a picture that has already moved up, so in between, the selected card's lit top border
// sat a line off the rest of its card.
//   So a frame is LINES, each of which costs exactly one row (cut to the width, autowrap off while
// they are written), and drawCards() below is handed the height before it draws a card.
const EL = '\x1b[K';
// One cell short of the edge, as the settings pages draw: a line that fills the last column leaves the
// cursor waiting to wrap, and what the erase after it does from there depends on the terminal.
function fitLine(l) { return clipSgr(l, W() - 1) + EL; }
// The last line ends without a newline: on the bottom row, one scrolls the whole frame up.
function drawFrame(lines) { out(`\x1b[?7l\x1b[H${lines.slice(0, H()).join('\n')}\x1b[J\x1b[?7h`); }

// One screen line of a row of cards. EACH CARD AND ITS RIGHT BORDER GO AT THEIR OWN COLUMN, whatever
// the text between them came to, because no table is right about every terminal: `⚠️` is one cell in
// some and two in others, a family emoji two or six. A line holding any such character is filled in
// first, or a text drawn narrower than it was counted would leave the last frame's cells showing.
const UNSURE = /[\u0300-\u1fff\u200b-\u200f\u2e80-\u{10ffff}]|\p{Extended_Pictographic}/u;
const toCol = (x) => `\x1b[${x}G`;
function cardRowLine(cardsLines, li) {
  return cardsLines.map((c, j) => {
    const x = 1 + j * (CW + 3);
    const [, look, body, border] = /^((?:\x1b\[[0-9;]*m)*)([^]*)([╮│╯](?:\x1b\[[0-9;]*m)*)$/.exec(c[li]);
    const fill = UNSURE.test(body) ? (li ? ' ' : '─').repeat(CW + 1) + toCol(x + 1) : '';   // a rule stays a rule
    return `${toCol(x)} ${look}${fill}${body}${toCol(x + CW + 2)}${border}`;
  }).join('') + (cardsLines.length * (CW + 3) < W() ? EL : '');
}
// The key help, on the one line it has: as many entries as fit, the lowest rank first, in the order
// they are listed. It used to wrap, and a second line of it is what pushed the header off.
function keyHelp(keys, w) {
  const kept = new Set();
  let used = 1 - 3;                                    // the lead-in space; the first entry has no ' · '
  for (const k of [...keys].sort((a, b) => a[0] - b[0])) {
    const n = visSgr(k[1]) + 3;
    if (kept.size && used + n > w) continue;
    kept.add(k); used += n;
  }
  return `${C.dim} ${keys.filter(k => kept.has(k)).map(k => k[1]).join(' · ')}${C.reset}`;
}
// A question that must be answered keeps all of its words: where one line cannot hold it, it takes
// two, because what a cut would lose is the end, and the end is which key says yes.
function askLines(s) { return visSgr(s) < W() ? [s] : wrapSgr(s, W() - 2).map(l => ' ' + l); }
// A card as one line, for a terminal that cannot hold a card: its title, and line `at` of its body.
function cardAsRow(lines, selected, at) {
  const plain = (l) => l.split(SGR).filter(t => !isSgr(t)).join('');
  const color = /^(?:\x1b\[[0-9;]*m)*/.exec(lines[at])[0];
  const title = plain(lines[0]).slice(1, -1).replace(/^─ /, '').replace(/ ?─*$/, '');
  const text = plain(lines[at]).slice(1, -1).trim().replace(/ {2,}/g, '  ');
  return `${selected ? `${C.bold}${C.white}▸ ` : '  '}${color}${padEndV(title, Math.max(12, Math.min(CW, W() - 18)))} ${text}${C.reset}`;
}
// WHAT THE LAST FRAME PUT WHERE, for the click and for the arrow keys: `at(x, y)` is the item under a
// 1-based cell, or -1, and `nc` how many it drew side by side. Recorded by the drawing rather than
// worked out again beside it. The hit-test had its own idea of where the cards start, and that was
// wrong twice: when the ship went up, and again whenever `Since you left` was on the screen.
let drawn = { nc: 1, at: () => -1 };
// head: `line`, or the ship with `beside` where that still leaves room for every card. `note(room)`:
// lines above the cards, at most `room` of them. `msg`: the prompt row, a blank line when there is
// nothing to say. `card(i)`: item i's five lines; `at`: which of them says the most on its own.
// `top` is the first card row on screen last time (null for the first frame); the new one is returned.
function drawCards({ line, beside, note = () => [], msg, count, sel, top, card, at, keys }) {
  const w = W(), h = H(), nc = cols(), rows = Math.ceil(count / nc);
  const foot = keyHelp(keys, w - 1);
  const above = note(Math.max(1, h - msg.length - 8));       // 8: the header, one row of cards, the keys
  // The ship is the first thing to go. The cards are the point of both screens, not the logo.
  const ship = bannerFits(above.length + msg.length + rows * 6);
  const head = [...(ship ? banner(beside) : [line]), ...above, ...msg];
  const all = head.length + rows * 6 <= h;                   // a row's sixth line is the gap under it
  const n = all ? rows : Math.floor((h - head.length - 1) / 6);
  if (n < 1 || w < CW + 3) {
    // NOT ONE ROW OF CARDS FITS: a line each, windowed by the settings page's helper. What gives way as
    // the rows run out is the keys, then the header; never a question, nor the row under the cursor.
    const say = (msg.some(l => l) ? msg : above.slice(0, 1)).slice(0, h);
    const keep = [...(h >= say.length + 2 ? [line] : []), ...say], tail = h >= say.length + 3 ? [foot] : [];
    const room = h - keep.length - tail.length;
    const shown = room > 0 ? windowLines([...Array(count).keys()], sel, room) : [];
    drawFrame([...keep, ...shown.map(i => (typeof i === 'number' ? cardAsRow(card(i), i === sel, at) : i)), ...tail].map(fitLine));
    drawn = { nc: 1, at: (x, y) => { const i = shown[y - 1 - keep.length]; return typeof i === 'number' ? i : -1; } };
    return top;
  }
  // WHOLE ROWS, and as few of them as it takes to keep the selected card on the screen: the cards hold
  // still while the cursor walks among them. The first frame has nothing to hold still, so it puts the
  // card it opens on (the session just left) mid-window.
  const row = Math.floor(sel / nc);
  let t = Math.max(row - n + 1, Math.min(row, top ?? row - (n >> 1)));
  t = Math.max(0, Math.min(t, rows - n));
  const up = t * nc, down = Math.max(0, count - (t + n) * nc);
  const lines = head.map(fitLine);
  for (let r = t; r < t + n; r++) {
    const cs = [];
    for (let i = r * nc; i < Math.min(count, (r + 1) * nc); i++) cs.push(card(i));
    for (let li = 0; li < 5; li++) lines.push(cardRowLine(cs, li));
    if (r < t + n - 1) lines.push(EL);
  }
  // The gap under the last row says what is off the screen, both ways, so scrolling costs no row and
  // moves no card. With nothing off the screen it is the blank line it always was, or gives way.
  if (!all) lines.push(fitLine(`   ${C.dim}${[up && `↑ ${up} more above`, down && `↓ ${down} more below`].filter(Boolean).join(' · ')}${C.reset}`));
  else if (lines.length + 2 <= h) lines.push(EL);
  drawFrame([...lines, fitLine(foot)]);
  drawn = { nc, at: (x, y) => {
    const gy = y - 1 - head.length, gx = x - 2;
    if (gy < 0 || gy >= n * 6 || gy % 6 >= 5 || gx < 0 || gx % (CW + 3) >= CW + 2 || gx >= nc * (CW + 3)) return -1;
    const i = (t + Math.floor(gy / 6)) * nc + Math.floor(gx / (CW + 3));
    return i < count ? i : -1;
  } };
  return t;
}

// ── SINCE YOU LEFT: the card at the top of the grid after an absence ───────────────────────
// The grid is one of the owner's two surfaces (lib/since-you-left.mjs): its own keystrokes, and a
// keystroke into any fleet pane (tmux's client_activity), say the owner is here. A return is the
// grid opening, or a key reaching it, when neither has happened for the away threshold.
//   THE KEY THAT WAKES IT IS NOT ACTED ON. It is how the owner said "I'm back", and acting on it
// too would make the first thing they see a session they attached to by accident — Enter would
// leave the grid before the card was drawn. So the first key shows the card and does nothing else,
// as a screen saver's does; every key after it is the grid's, and Esc puts the card away.
//   THE TMUX READING IS SAMPLED, NOT ASKED AT THE KEY. A grid drawn inside a tmux pane moves that
// client's activity on the very keystroke being judged, so asking then would always answer "here".
// A reading taken by the timer before the key cannot contain it; a minute's staleness cannot move
// a thirty-minute answer.
//   THE CARD ITSELF is the module's CLI, run asynchronously: it reads every fleet's files and asks
// tmux about each, and the grid must not freeze while it does.
let sinceCard = null, sinceTmux = 0, sinceTmuxAt = 0;
function sinceSampleTmux(force = false) {
  if (!SYL || (!force && Date.now() - sinceTmuxAt < 60000)) return;
  sinceTmuxAt = Date.now();
  const socks = [...new Set([SOCK, ...ALL_PROJECTS.map(t => t.sock)])];
  sinceTmux = SYL.tmuxActivity(socks);
}
function sinceCheck(why) {
  if (!SYL) return false;
  const r = SYL.checkReturn('grid', { extra: sinceTmux });
  if (why === 'key') SYL.markTyped('grid');     // an open is not typing; a re-exec opens too
  if (!r.back) return false;
  sinceCard = { since: r.since, loading: true, why };
  execFile(process.execPath, [fileURLToPath(new URL('../lib/since-you-left.mjs', import.meta.url)), 'card', '--since', String(r.since), '--json'],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (!sinceCard || sinceCard.since !== r.since) return;
      try { sinceCard = { ...JSON.parse(stdout), since: r.since }; } catch { sinceCard = { since: r.since, failed: String((err && err.message) || 'no answer').split('\n')[0] }; }
      if (mode === 'grid') render();
    });
  return true;
}
const SINCE_MARK = { waiting: ['!', 'yellow'], blocked: ['×', 'red'], merged: ['⇡', 'cyan'], finished: ['✓', 'green'] };
// A line that is a link (a PR) is an OSC 8 hyperlink: a terminal that knows them opens it on a
// click, and one that does not prints the text alone.
const osc8 = (href, text) => (/^https:\/\//.test(href || '') ? `\x1b]8;;${href}\x1b\\${text}\x1b]8;;\x1b\\` : text);
// As lines, and never more than `room` of them: it sits above the cards, and the cards keep a row
// on the screen whatever happened while the owner was away. What does not fit joins the `more` count.
function sinceLines(room) {
  if (!sinceCard) return [];
  const w = Math.max(30, W() - 4);
  const hint = `${C.dim}  esc dismisses${C.reset}`;
  if (sinceCard.loading) return [` ${C.yellow}${C.bold}Since you left${C.reset}${C.dim} — reading what happened…${C.reset}${hint}`, ''].slice(0, room);
  if (sinceCard.failed) return [` ${C.yellow}${C.bold}Since you left${C.reset}${C.dim} — could not be read: ${clip(sinceCard.failed, w - 40)}${C.reset}${hint}`, ''].slice(0, room);
  const head = ` ${C.yellow}${C.bold}${clip(sinceCard.head || 'Since you left', w - 16)}${C.reset}${hint}`;
  if (room < 3) return [head, ''].slice(0, room);
  const all = sinceCard.lines || [], extra = Math.max(0, sinceCard.more || 0);
  const n = all.length + (extra ? 3 : 2) <= room ? all.length : room - 3;
  const more = extra + all.length - n;
  return [
    head,
    ...all.slice(0, n).map((l) => {
      const [m, col] = SINCE_MARK[l.kind] || ['·', 'dim'];
      return `   ${C[col] || ''}${m}${C.reset} ${osc8(l.href, clip(l.text, w - 4))}`;
    }),
    ...(more ? [`   ${C.dim}… and ${more} more${C.reset}`] : []),
    '',
  ];
}

function renderGrid() {
  // Counted by statusCounts() so the header, --plain and --json cannot disagree; limit
  // and interrupted are separate buckets there and never folded into ready.
  const { need_you: need, working: work, ready, parked, limit: limited, interrupted: cut }
    = statusCounts(cards);
  const crumb = SUB ? ` ${C.bold}› ${SUB}${C.reset}${C.dim} (sub-lead)${C.reset}` : '';
  const whose = ` ${C.bold}ghostfleet${C.reset} ${C.dim}[${PROFILE}:${Z}]${C.reset}${crumb}   `;
  const counts = `${C.red}${need} need you${C.reset} · ${C.cyan}${work} working${C.reset} · ${C.green}${ready} ready${C.reset}` +
    (cut ? ` · ${C.yellow}${cut} interrupted${C.reset}` : '') +
    (limited ? ` · ${C.yellow}${limited} at limit${C.reset}` : '') +
    (parked ? ` · ${C.grey}${parked} parked${C.reset}` : '');
  // After the counts where it fits with its command, and before them where it does not: a line cut at
  // the edge of the window would lose exactly this.
  const waiting = forYouCount(), room = W() - 5 - visSgr(whose);
  const fits = forYouText(waiting, room - visSgr(counts)), after = fits.includes('/ledger') ? fits : '';
  const first = forYouText(waiting, Math.min(room, `${waiting} for you: /ledger`.length)) || `${waiting} for you`;
  const line = whose + (!waiting ? counts : after ? `${counts} · ${C.yellow}${after}${C.reset}` : `${C.yellow}${first}${C.reset} · ${counts}`);
  // Same banner as the Projects screen, with the live counts beside the ship. Falls
  // back to the one-line header on a window too small to spend the rows on.
  const beside = [
    `${C.bold}ghostfleet${C.reset} ${C.dim}[${PROFILE}:${Z}]${C.reset}${crumb}`,
    `${C.red}${need} need you${C.reset} · ${C.cyan}${work} working${C.reset} · ${C.green}${ready} ready${C.reset}` +
      (parked ? ` · ${C.grey}${parked} parked${C.reset}` : ''),
    ...(waiting ? [`${C.yellow}${forYouText(waiting)}${C.reset}`] : []),
  ];
  let msg = [''];
  const killW = confirmKill ? cards.find(c => c.name === confirmKill)?.workers : null;
  if (confirmReopen)
    msg = askLines(`${C.yellow}${C.bold} reopen all ${confirmReopen.length} lost session${confirmReopen.length === 1 ? '' : 's'} in this fleet?${C.reset}` +
           `${C.yellow} each on its own conversation, one at a time · y = yes · any other key = cancel${C.reset}`);
  else if (confirmKill && killW?.total)
    // THE ASK. A sub-lead does not go alone: its workers are stopped with it and their
    // worktrees reclaimed where fleet-clean's gates say that is safe (fleet-stop --children).
    msg = askLines(`${C.red}${C.bold} stop sub-lead '${confirmKill}' AND its ${killW.total} worker${killW.total === 1 ? '' : 's'} (worktrees reclaimed where safe)?${C.reset}` +
           `${C.red} y = yes · any other key = cancel${C.reset}`);
  else if (confirmKill && cards.find(c => c.name === confirmKill)?.lost)
    msg = askLines(`${C.red}${C.bold} dismiss lost session '${confirmKill}'?${C.reset}${C.red} forgets the card; the conversation stays on disk · y = yes · any other key = cancel${C.reset}`);
  else if (confirmKill)
    msg = askLines(`${C.red}${C.bold} kill session '${confirmKill}'?${C.reset}${C.red} y = yes · any other key = cancel${C.reset}`);
  else if (confirmWt)
    msg = askLines(confirmWt.busy
      ? `${C.yellow}${C.bold} removing worktree '${path.basename(confirmWt.path)}'…${C.reset}` +
        `${C.yellow} deleting the checkout — this can take a minute on a big one${C.reset}`
      : confirmWt.force
      ? `${C.red}${C.bold} ${clip(confirmWt.msg, Math.max(20, W() - 40))}${C.reset}` +
        `${C.red} — f = remove anyway · any key = cancel${C.reset}`
      : `${C.red}${C.bold} remove worktree '${path.basename(confirmWt.path)}' (${confirmWt.branch})?${C.reset}` +
        `${C.red} y = yes · any other key = cancel${C.reset}`);
  else if (srchQ != null)
    msg = [searchLine()];
  else if (wtRmMsg)
    msg = [`${C.yellow}${C.bold} ${wtRmMsg}${C.reset}`];
  else if (jumpStage)
    msg = [jumpHint()];
  else if (!cards.length)
    // STEP 3 OF THE FIRST-RUN PATH, and it lands here rather than on the Projects screen
    // because this is where the key works. A project with no sessions draws exactly one
    // card, `+ new session`, which says what it is and not that `n` is how you get one —
    // and `n` is the whole point of the screen. The line costs a row that was already
    // blank (it is the slot the confirm prompts use), and only on a fleet with nothing
    // running, so it cannot crowd a screen anyone is actually working on.
    msg = askLines(` ${C.green}nothing running yet${C.reset} ${C.dim}— press ${C.reset}n${C.dim} to start your first session, or ${C.reset}w${C.dim} to cut a worktree for one${C.reset}`);
  const hits = new Set(srchMatches());
  const hlOf = (idx) => srchQ ? { q: srchQ, hit: hits.has(idx) } : null;
  // `x` means two different things depending on what's selected, so the footer says
  // which one it means RIGHT NOW rather than making you find out by pressing it.
  const xVerb = items[sel]?.freeWt ? 'x remove wt' : 'x kill';
  // N EARNS ITS OWN ENTRY, next to `n`, for the same reason `p pause · P resume` has two:
  // the shift variant is not guessable from the base one. It was bound and documented on
  // the picker's own header and nowhere a person looks BEFORE pressing something —
  // reported as not being able to find it at all, after landing on what looked like a
  // duplicate of master.
  //   THE RANK IS WHAT A NARROW WINDOW KEEPS (keyHelp): the way in, out and to a session first, then
  // what starts and ends one. Last come the keys a reader would try anyway (the arrows) or that
  // another screen also names (the tabs, the jump).
  const keys = [
    [12, '↑↓←→/hjkl move'], [2, '/ find'], ...(SUB ? [] : [[16, '⇧hjkl reorder']]), [1, '⏎/1-9 enter'],
    ...(SUB ? [] : [[3, 'n new'], [5, 'N parallel'], [7, 'w worktree']]),
    [11, 't stack'], [13, 's sched'], [14, 'p pause · P resume'], [4, xVerb],
    // Only when there is something to reopen: a key nobody can use is a word the eye skips.
    ...(cards.some(c => c.lost) ? [[6, 'R reopen all lost']] : []),
    [8, ', settings'], [15, 'Ctrl-t term'], [15, 'Ctrl-n edit'], [10, 'Ctrl-f jump'], [9, 'Ctrl-p/Q projects'],
    [0, SUB ? 'q/` up to the top grid' : 'q/` back'],
  ];
  gTop = drawCards({
    line, beside, note: sinceLines, msg, count: items.length, sel, top: gTop, keys, at: 1,
    card: (idx) => {
      const it = items[idx];
      return it.newCard ? newCardLines(idx === sel)
           : it.freeWt  ? freeCardLines(it.freeWt, idx === sel, idx, hlOf(idx))
           : cardLines(it.card, idx === sel, idx, hlOf(idx));
    },
  });
}

function renderPicker() {
  let buf = '\x1b[H';
  // WHICH HALF IS SURPRISING: `n` RESUMES. Picking a checkout that already has a
  // conversation — master's own, most obviously — reopens that conversation, so the new
  // card reads as a duplicate of the session you already had rather than as a second one.
  // That is the whole of the report this line answers, so it is said on the screen where
  // the checkout is picked and not only in the release notes.
  buf += pickFresh
    ? ` ${C.bold}new PARALLEL session${C.reset} ${C.dim}— a FRESH conversation, alongside whatever is already in that checkout${C.reset}\x1b[K\n\x1b[K\n`
    : ` ${C.bold}new session${C.reset} ${C.dim}— RESUMES that checkout's conversation (press ${C.reset}N${C.dim} instead for a fresh one)${C.reset}\x1b[K\n\x1b[K\n`;
  if (checkouts.length === 0) {
    buf += `${C.yellow}  no git checkouts found automatically${C.reset}\x1b[K\n`;
    buf += `${C.dim}  looked in: ${discoverRoots().map(r => r.replace(HOME, '~')).join(', ')}${C.reset}\x1b[K\n`;
    buf += `${C.dim}  fix: put one path per line in ~/.config/ghostfleet/checkouts${C.reset}\x1b[K\n`;
  } else {
    checkouts.forEach((c, i) => {
      const mark = i === pickSel ? `${C.bold}${C.green}▸ ` : '  ';
      const end = i === pickSel ? C.reset : '';
      buf += `${mark}${c.replace(HOME, '~')}${end}\x1b[K\n`;
    });
  }
  buf += `\x1b[K\n${C.dim} ↑↓ move · ⏎ name it · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}

// ── THE SESSIONS ALREADY PARKED IN A CHECKOUT ────────────────────────────────
// Asked for in the owner's words — "could you add a list of parked parallel sessions pls".
// The name screen was the one place a person states "I want a session in THIS checkout",
// and it offered only a new one, while the checkout's hibernated and exited sessions sat
// elsewhere on the grid, or (for a hibernated one, before its card existed) nowhere. So the
// screen lists them, and picking one reopens it instead of starting a stranger beside it.
//   REOPENING IS AN ATTACH, NOT A THIRD VERB. bin/ghostfleet's attach path already wakes a
// session with an asleep marker, and an exited session's pane is held open offering to
// resume — so `attach<US><name>` is exactly what its card's Enter emits, and one consumer
// behind every way in stays one consumer.
//   A CHECKOUT IS ITS PATH OR BELOW IT, never a prefix of the string: `acme-api` is not
// inside `acme-api-2`, and worktrees are siblings with exactly that shape of name.
function parkedIn(dir) {
  const inside = p => !!p && (p === dir || p.startsWith(dir + path.sep));
  const live = tmuxList();
  const rows = [];
  for (const s of asleepSessions(new Set(live.map(l => l.name))))
    if (inside(s.cwd)) rows.push({ name: s.name, kind: 'asleep', at: s.asleepAt || 0 });
  for (const s of live) {
    if (isLead(s.name) || !isExited(s.name) || !inside(s.cwd)) continue;
    rows.push({ name: s.name, kind: 'exited', at: mtimeSec(exitedFile(s.name)) || 0 });
  }
  return rows.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
}
function enterNamePrompt() {
  nameInput = path.basename(nameCwd); parked = parkedIn(nameCwd); parkSel = -1; mode = 'nameprompt';
}

function renderNamePrompt() {
  let buf = '\x1b[H';
  const onName = parkSel < 0;
  buf += ` ${C.bold}session name${C.reset} ${C.dim}— ${nameCwd.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` name:  ${C.bold}${nameInput}${C.reset}${onName ? '▏' : ''}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} a live session with the same name gets -2/-3 appended automatically${C.reset}\x1b[K\n\x1b[K\n`;
  if (parked.length) {
    const nowS = Math.floor(Date.now() / 1000);
    buf += ` ${C.bold}or reopen one parked here${C.reset}\x1b[K\n`;
    parked.slice(0, 9).forEach((r, i) => {
      const on = i === parkSel;
      const what = r.kind === 'asleep'
        ? `☾ asleep${r.at ? ' ' + humanAge(Math.max(0, nowS - r.at)) : ''}`
        : '⏹ exited';
      buf += `${on ? `${C.bold}${C.green} ▸ ` : '   '}${i + 1}  ${padEndV(clip(r.name, 28), 28)}${C.reset} ${C.dim}${what}${C.reset}\x1b[K\n`;
    });
    buf += '\x1b[K\n';
  }
  const next = installedAgents().length > 1 ? 'pick an agent' : 'create';
  buf += onName
    ? `${C.dim} ⏎ ${next}${parked.length ? ' · ↓ the parked list' : ''} · esc/\` back to the checkout list${C.reset}\x1b[K\n\x1b[J`
    : `${C.dim} ⏎ reopen · 1-${Math.min(9, parked.length)} reopen that one · ↑ back to the name · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}

// Which coding CLIs are actually usable, from the adapter. Cached for the process:
// this only gates a UI step, and re-shelling per keystroke would be silly.
// Resolved as our own sibling first, for the same reason busyReFor does it — a PATH
// miss would silently collapse the choice to claude-only and nobody would know why.
let _agents = null;
function installedAgents() {
  if (_agents) return _agents;
  _agents = ['claude'];
  for (const bin of [SIBLING_AGENT_BIN, 'fleet-agent']) {
    try {
      const out = execFileSync(bin, ['installed'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const list = out.split('\n').map(s => s.trim()).filter(s => /^[a-z0-9_-]+$/.test(s));
      if (list.length) _agents = list;
      break;                       // it ran; its answer stands even if short
    } catch { /* not there — try the next */ }
  }
  return _agents;
}

// Only reached when more than one agent is installed, so a claude-only machine
// never sees this screen and its new-session flow is unchanged.
function renderAgentPick() {
  const agents = installedAgents();
  let buf = '\x1b[H';
  buf += ` ${C.bold}agent${C.reset} ${C.dim}— ${nameInput} in ${nameCwd.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  agents.forEach((a, i) => {
    const on = i === agentSel;
    const mark = on ? `${C.bold}${C.white} ▸ ` : '   ';
    // Say what you're giving up BEFORE the choice, not after it goes wrong.
    const caps = [];
    if (a !== 'claude') {
      if (agentField(a, 'hooks') !== 'yes')  caps.push('no done/need-you nudges');
      if (agentField(a, 'resume') !== 'yes') caps.push('no resume');
      if (agentField(a, 'budget') !== 'yes') caps.push('not budget-metered');
    }
    const note = caps.length ? `  ${C.dim}(${caps.join(' · ')})${C.reset}` : '';
    buf += `${mark}${on ? C.bold + C.white : C.reset}${padEndV(a, 12)}${C.reset}${note}\x1b[K\n`;
  });
  buf += `\x1b[K\n${C.dim} ↑↓/jk move · ⏎ create · esc/\` back to the name${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
// one adapter field, cached per (agent,field) — used only to annotate the picker
const _fieldCache = new Map();
function agentField(agent, field) {
  const k = `${agent}\u0000${field}`;
  if (_fieldCache.has(k)) return _fieldCache.get(k);
  let v = '';
  for (const bin of [SIBLING_AGENT_BIN, 'fleet-agent']) {
    try { v = execFileSync(bin, ['field', agent, field], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); break; }
    catch { /* try the next */ }
  }
  _fieldCache.set(k, v);
  return v;
}

function renderSchedule() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}schedule a message${C.reset} ${C.dim}→ ${schedFor}${C.reset}\x1b[K\n`;
  const existing = readSched(schedFor);
  if (schedPending(existing))
    buf += ` ${C.yellow}currently: @${clockLabel(existing.at)} "${existing.msg}"${existing.held ? ' (waits for an answer)' : ''}${C.reset} ${C.dim}— a new time replaces it; empty + ⏎ cancels${C.reset}\x1b[K\n`;
  else
    buf += '\x1b[K\n';
  const parts = schedInput.split('|');
  const at = parseWhen((parts[0] || '').trim());
  const msg = (parts[1] || 'continue').trim() || 'continue';
  buf += ` send at:  ${C.bold}${schedInput}${C.reset}▏\x1b[K\n`;
  buf += at
    ? ` ${C.green}→ ${clockLabel(at)}  (${new Date(at * 1000).toLocaleString()})${C.reset}\x1b[K\n`
    : ` ${C.dim}→ enter a time${C.reset}\x1b[K\n`;
  buf += ` ${C.dim}message:${C.reset} ${msg}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} examples: 3:50am · 15:30 · +2h   ·   customize text with  <time> | <message>${C.reset}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} ⏎ schedule · empty + ⏎ clears a pending one · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
// settings page: per-SESSION toggle for the worker→master auto-nudge
function renderSettings() {
  const names = cards.map(c => c.name);
  gSetSel = Math.max(0, Math.min(gSetSel, Math.max(0, names.length - 1)));
  const pOn = projPushOn();
  // One cell short of the edge, as the Projects settings page draws: a line that fills the last
  // column leaves the cursor waiting to wrap, and the second header line is wider than 80.
  const width = W() - 1, rows = H();
  const body = [];
  if (!names.length) body.push(` ${C.dim}(no sessions yet)${C.reset}`);
  names.forEach((n, i) => {
    const st = sessPush(n), selRow = i === gSetSel;
    const badge = st === 'on'  ? `${C.green}● on     ${C.reset}`
                : st === 'off' ? `${C.red}○ off    ${C.reset}`
                :                `${C.grey}· inherit${C.reset}`;
    // A sub-lead's child inherits from the SUB-LEAD first, and with neither saying anything
    // it pushes unless the project is switched off (hooks/fleet-event.sh, PRECEDENCE).
    const par = (cards[i] && cards[i].parent) || null;
    const parSt = par ? sessPush(par) : 'inherit';
    const detail = st !== 'inherit' ? 'this session'
      : par && parSt !== 'inherit' ? `follows ${par} · ${parSt}`
      : par ? `follows project · ${fs.existsSync(path.join(FLEET_DIR, SOCK + '.notify-lead-off')) ? 'off' : 'on'}`
      : `follows project · ${pOn ? 'on' : 'off'}`;
    body.push(`${selRow ? `${C.bold}${C.white}▸ ` : '   '}${badge}  ` +
           `${(selRow ? C.bold + C.white : C.reset) + padEndV(n, 22) + C.reset} ${C.dim}${detail}${C.reset}`);
  });
  // What stays is the title, the line about precedence and the keys; the rows are cut around the
  // cursor by the same helper the Projects page uses, and the spacers go first when short.
  const title = ` ${C.bold}settings${C.reset} ${C.dim}— worker → master auto-nudge, per session${C.reset}`;
  const info = ` ${C.dim}a session's own setting wins over the project's.  project ${C.reset}${C.bold}${Z}${C.reset}${C.dim}: ${C.reset}` +
         `${pOn ? `${C.green}on` : `${C.grey}off`}${C.reset} ${C.dim}(change on the projects screen → ,)${C.reset}`;
  const keys = [
    ' ↑↓/jk move · space/⏎ cycle inherit → on → off · r rename · l label · esc/` back',
    ' ↑↓ move · space cycle · r rename · l label · esc back',
    ' ↑↓ · space · esc back',
  ].find(f => vis(f) <= width) || ' esc back';
  const roomy = rows >= 8;
  const head = rows >= 4 ? [title, info, ...(roomy ? [''] : [])] : [title];
  const foot = [...(roomy ? [''] : []), `${C.dim}${keys}${C.reset}`];
  const frame = [...head, ...windowLines(body, gSetSel, Math.max(1, rows - head.length - foot.length)), ...foot];
  // The last line ends without a newline: on the bottom row, one scrolls the whole frame up.
  out(`\x1b[H${frame.slice(0, rows).map(l => clipSgr(l, width) + '\x1b[K').join('\n')}\x1b[J`);
}
function renderRename() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}rename${C.reset} ${C.dim}— ${renameOld}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` new name:  ${C.bold}${renameInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += (renameMsg ? `${C.red}${renameMsg}${C.reset}` : '') + '\x1b[K\n\x1b[K\n';
  buf += `${C.dim} renames the tmux session AND moves its worktree folder (git worktree move)${C.reset}\x1b[K\n`;
  buf += `${C.dim} ⏎ rename · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
// The insertable text in a stdin chunk. A PASTE (and a fast enough typist) arrives
// as one multi-character read, which a `key.length === 1` test drops on the floor
// without a sound — and a base ref is exactly the kind of thing you paste rather
// than type. Anything starting with ESC is an escape sequence (arrows, shift-tab),
// never text. '.' and ':' go for the same reason the naming screen bars them: tmux
// rejects both in a session name, and this name becomes one.
function typedText(key) {
  if (!key || key.startsWith('\x1b')) return '';
  return [...key].filter(ch => ch >= ' ' && ch !== '\x7f' && ch !== '.' && ch !== ':').join('');
}
// The fields the new-worktree form shows. `agent` only appears when there is
// actually a choice to make — the same rule the naming screen uses before it
// detours through the agent picker, so a claude-only machine sees three rows.
function wtRows() {
  const rows = [
    { key: 'name',   label: 'name',   hint: 'the session + the folder' },
    { key: 'branch', label: 'branch', hint: 'blank = same as the name' },
    { key: 'from',   label: 'from',   hint: 'base ref for a new branch' },
  ];
  if (installedAgents().length > 1) rows.push({ key: 'agent', label: 'agent', hint: '←/→ to change' });
  return rows;
}
function renderNewWorktree() {
  const repo = mainRepo();
  const rows = wtRows();
  const target = repo ? path.join(path.dirname(repo), wtFields.name || '…') : '(nowhere — no git checkout)';
  let buf = '\x1b[H';
  buf += ` ${C.bold}new worktree${C.reset} ${C.dim}— a sibling checkout of ${path.basename(repo || Z)}, on its own branch${C.reset}\x1b[K\n`;
  buf += ` ${C.cyan}${target.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  rows.forEach((r, i) => {
    const on = i === wtSel;
    // branch shows what it will ACTUALLY use when left blank, rather than nothing —
    // the default is the name, and a blank line reads like "no branch".
    const val = wtFields[r.key] || '';
    const shown = (r.key === 'branch' && !val) ? `${wtFields.name || ''}${C.dim} (from the name)${C.reset}` : val;
    const cursor = (on && r.key !== 'agent') ? '▌' : '';
    buf += `${on ? ` ${C.bold}${C.white}▸ ` : '   '}${padEndV(r.label, 8)}${C.reset}` +
           `${on ? C.white : C.dim}${shown}${cursor}${C.reset}` +
           `${C.dim}${on ? `   ${r.hint}` : ''}${C.reset}\x1b[K\n`;
  });
  buf += '\x1b[K\n';
  // A CONSTANT-HEIGHT MESSAGE BLOCK. fleet-spawn's refusals are paragraphs (see
  // spawnFailLines), and a block that grew with them would walk the footer down the
  // screen and, on the next render, leave the old footer drawn below the new one —
  // this screen redraws from cursor-home and never clears. So always spend WT_MSG_ROWS
  // rows, blank when there is nothing to say. Every line is clipped to the pane, since
  // one wrapped line costs a row just the same.
  const msgRows = Math.max(1, Math.min(WT_MSG_ROWS, H() - rows.length - 8));
  const body = wtBusy ? ['creating the worktree and starting the session…']
             : wtMsg  ? wtMsg.split('\n') : [];
  for (let i = 0; i < msgRows; i++) {
    const line = body[i];
    buf += (line ? ` ${i === 0 ? (wtBusy ? C.yellow : C.red) : C.dim}${clip(line.replaceAll(HOME, '~'), W() - 2)}${C.reset}` : '')
         + '\x1b[K\n';
  }
  buf += '\x1b[K\n';
  buf += `${C.dim} ↑↓/tab field · ⏎ create + open · esc/\` cancel${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function renderLabel() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}label${C.reset} ${C.dim}— what the card calls ${labelFor}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` label:  ${C.bold}${labelInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} Display only. The session is still '${labelFor}' — that is what fleet-send${C.reset}\x1b[K\n`;
  buf += `${C.dim} addresses and what the Ctrl-f chord counts, and the card keeps showing it.${C.reset}\x1b[K\n`;
  buf += `${C.dim} Empty clears the label.${C.reset}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} ⏎ save · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function render() {
  if (mode === 'grid') { if (gSettings) renderSettings(); else renderGrid(); }
  else if (mode === 'label') renderLabel();
  else if (mode === 'picker') renderPicker();
  else if (mode === 'nameprompt') renderNamePrompt();
  else if (mode === 'agentpick') renderAgentPick();
  else if (mode === 'rename') renderRename();
  else if (mode === 'newwt') renderNewWorktree();
  else renderSchedule();
}

// ── input ───────────────────────────────────────────────────────────────
function cleanup() {
  try { process.stdin.setRawMode(false); } catch {}
  out('\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?7h\x1b[?1049l');   // disable mouse, show cursor, wrap on, leave alt-screen
}
function finish(result) {
  cleanup();
  clearInterval(timer);
  process.stdout.write(result || '');
  process.exit(0);
}

// ── a refresh can never wedge the screen ────────────────────────────────────────
// Every synchronous child blocks the event loop, and a blocked loop runs no signal
// handler and reads no key: SIGTERM queues behind it and the screen looks immortal. The
// programs the REFRESH path calls (tmux, every 1.2s; git and pgrep beside it) are the
// ones that can wedge without anyone asking — a tmux server that stops answering takes
// the screen with it — so they get a bound unless the call site chose its own. Long,
// user-initiated calls (a worktree spawn, a wake) run other programs and are left alone:
// they are asked for and can legitimately take a while.
//   A bound per call is not enough on its own: one refresh makes a tmux call per session
// and then some, all in a row, and the handler waits for the whole refresh. So the first
// call that runs out trips a breaker, and that program's calls fail at once (every caller
// already treats a failure as "no answer") until it has had a few seconds to recover.
// Worst case a signal waits one bound, not one bound per call.
//   It patches child_process itself rather than wrapping the calls here, because half the
// refresh is in lib/ (fleet-scan's tmux calls were the ones measured still blocking after
// the first cut wrapped only this file's). syncBuiltinESMExports carries the patch into
// every module's named imports. Interactive screens only: --plain, --json and the
// libraries' other callers keep stock behaviour.
const SYNC_BOUND_MS = { tmux: 3000, git: 10000, pgrep: 3000 };
function boundSyncChildren() {
  const wedged = {};
  const bound = (file, opts) => {
    const ms = SYNC_BOUND_MS[path.basename(String(file))];
    if (!ms || (opts && opts.timeout !== undefined)) return null;
    if (Date.now() < (wedged[path.basename(String(file))] || 0)) return 'wedged';
    return ms;
  };
  const trip = (file, ms) => { wedged[path.basename(String(file))] = Date.now() + 2 * ms; };
  const realExec = cp.execFileSync, realSpawn = cp.spawnSync;
  const split = (args, opts) => Array.isArray(args) ? [args, opts] : [[], args];
  cp.execFileSync = function (file, a, o) {
    const [args, opts = {}] = split(a, o), ms = bound(file, opts);
    if (ms === null) return realExec.call(this, file, a, o);
    if (ms === 'wedged') { const e = new Error(`${file} is not answering`); e.code = 'ETIMEDOUT'; throw e; }
    try { return realExec.call(this, file, args, { ...opts, timeout: ms, killSignal: 'SIGKILL' }); }
    catch (e) { if (e.code === 'ETIMEDOUT') trip(file, ms); throw e; }
  };
  cp.spawnSync = function (file, a, o) {
    const [args, opts = {}] = split(a, o), ms = bound(file, opts);
    if (ms === null) return realSpawn.call(this, file, a, o);
    if (ms === 'wedged') { const e = new Error(`${file} is not answering`); e.code = 'ETIMEDOUT';
      return { pid: 0, output: [null, '', ''], stdout: opts.encoding ? '' : Buffer.alloc(0), stderr: opts.encoding ? '' : Buffer.alloc(0), status: null, signal: null, error: e }; }
    const r = realSpawn.call(this, file, args, { ...opts, timeout: ms, killSignal: 'SIGKILL' });
    if (r.error?.code === 'ETIMEDOUT') trip(file, ms);
    return r;
  };
  syncBuiltinESMExports();
}

// ── never outlive the launcher ──────────────────────────────────────────────
// Every screen runs inside `choice="$(node … </dev/tty)"`, so its parent is a bash
// SUBSHELL and the launcher is one level further up. Kill the launcher and the subshell
// is reparented to init — still alive, so this process's ppid does not change — and the
// screen goes on in a process group that is no longer the terminal's foreground: the
// shell takes the terminal back, and the orphan keeps redrawing over whatever runs there
// next, every 1.2s. Seen live: a second ghostfleet in the same window showed a blank screen
// and a cursor, two programs painting one terminal. A trap in the launcher cannot prevent
// it — bash defers a trapped signal until the command substitution's child has exited,
// which is this process — so the screen watches for itself.
//   What it watches is its own JOB: every ancestor that shares its process group, up to
// and including the group's leader (the launcher, or the shell job that ran it), plus the
// direct parent. Any of them gone means the job that owned the terminal is over. The
// terminal's foreground group is not polled separately: a screen in a background group
// whose job is still alive is STOPPED by the kernel on its next write (SIGTTOU), which is
// the job-control shell's to resume or kill — and one whose job is gone is caught here.
function jobChain() {
  let rows;
  try { rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); }
  catch { return []; }
  const proc = new Map();
  for (const l of rows.split('\n')) {
    const [pid, ppid, pgid] = l.trim().split(/\s+/).map(Number);
    if (pid) proc.set(pid, { ppid, pgid });
  }
  const me = proc.get(process.pid);
  if (!me || me.pgid === process.pid) return [];      // we lead our own group: nothing above us is ours
  const chain = [];
  for (let p = me.ppid; proc.get(p)?.pgid === me.pgid && !chain.includes(p); p = proc.get(p).ppid) {
    chain.push(p);
    if (p === me.pgid) break;                          // the leader
  }
  return chain;
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// Leave without exiting normally: node's own exit path restores the termios it saw at
// startup — with SIGTTOU blocked, so even from the background it succeeds — which would
// drop whoever owns the terminal now (a tmux client in raw mode) back to cooked mode under
// its feet. SIGKILL is the one exit that runs none of that.
function abandon() {
  try { process.kill(process.pid, 'SIGKILL'); } catch {}
  process.reallyExit?.(1);
}
// The launcher is gone and the shell has the terminal back — within one poll, so too soon
// for anyone to have started something else there. Give it back the screen modes this
// screen turned on (alt-screen, mouse reporting, hidden cursor), or the prompt lands inside
// the grid's picture and every click types escape codes into it. Termios is left alone for
// the reason above; a shell sets its own at every prompt. The write goes through the async
// stream so a terminal that has stopped reading cannot hold us, and the deadline exits
// whether or not it landed.
function abandonScreen() {
  clearInterval(timer);                                // no redraw after the restore
  setTimeout(abandon, 300).unref();
  try { tty.write('\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l', abandon); } catch { abandon(); }
}
function watchLauncher() {
  const ppid0 = process.ppid, chain = jobChain();
  const watch = setInterval(() => {
    if (process.ppid !== ppid0 || chain.some(p => !alive(p))) { clearInterval(watch); abandonScreen(); }
  }, Number(process.env.CLAUDE_FLEET_SCREEN_WATCH_MS) || 1000);
  watch.unref();
  // The terminal itself going away: a hangup, or a read that fails (EIO is what a
  // background group gets for reading a terminal it no longer owns) or ends. Unhandled,
  // the read error crashed the screen with a stack trace across the next job's screen.
  process.on('SIGHUP', abandon);
  process.stdin.on('error', abandon);
  process.stdin.on('end', abandon);
  tty.on('error', abandon);
}

// ── ^F jump chord ───────────────────────────────────────────────────────────
// The chord tmux implements as key tables (see tmux/cf.tmux.conf) is only reachable
// from INSIDE a session, so these Node screens implement the same grammar and emit
// the same action strings — one grammar, two entry points, both resolved by
// ghostfleet's take_jump:
//   ^F <p> <s>  -> jumps:<p>:<s>     ^F <p> ⏎ / m  -> jumpm:<p>   (that project's master)
//   ^F <p> s    -> jump:<p>          ^F s <p>      -> jump:<p>    (its session grid)
//   ^F p        -> projects          esc / ^C      -> cancel
// jumpKey returns the action to emit, 'handled' when it consumed the key mid-chord,
// or null when no chord is active — so plain digits, s, p and ^C behave as before.
let jumpStage = null;        // null | 'first' | 'proj' | 'grid'
let jumpProj = '';           // project digit collected at the 'first' stage
function jumpHint() {
  const k = s => `${C.reset}${C.bold}${s}${C.dim}`;
  const body = jumpStage === 'first'
    ? `project? ${k('1-9')} · ${k('s')} + digit = that project's grid · ${k('p')} = projects · ${k('esc')}`
    : jumpStage === 'grid'
      ? `session grid of project? ${k('1-9')} · ${k('esc')}`
      : `project ${k(jumpProj)}, session? ${k('1-9')} · ${k('⏎/m')} = master · ${k('s')} = grid · ${k('esc')}`;
  return ` ${C.yellow}${C.bold}jump →${C.reset} ${C.dim}${body}${C.reset}`;
}
// The search's prompt, in the confirm/jump row under the header — the row every other
// one-line mode on this screen already speaks in, styled like jumpHint: a yellow lead,
// dim prose, the keys themselves bright. ONE ROW, ALWAYS: a line that wraps pushes the
// whole grid down and reflows it under the cursor you are steering, so the hint drops to
// its short form before it would wrap, and the query is clipped before the hint goes.
// The Projects screen asks the same question about projects (see pSrch), so the line is
// drawn from what it is handed: one wording for both screens, with the noun swapped.
function searchLine() { return searchLineOf(srchQ, srchTyping, srchMatches(), sel, 'agent'); }
function searchLineOf(srchQ, srchTyping, m, sel, noun) {
  const k = s => `${C.reset}${C.bold}${s}${C.dim}`;
  const q = clip(srchQ, Math.max(8, W() - 52));
  const lead = ` ${C.yellow}${C.bold}/${C.reset}${C.bold}${q}${C.reset}${srchTyping ? `${C.rev} ${C.unrev}` : ' '} `;
  const leadW = 2 + vis(q) + 2;
  const fits = (plain) => leadW + vis(plain) <= W() - 1;
  if (!srchQ)
    return lead + `${C.dim}type part of ${noun === 'agent' ? 'an agent' : `a ${noun}`}'s name · ${k('esc')} cancel${C.reset}`;
  if (!m.length)
    return lead + `${C.yellow}no ${noun} matches '${q}'${C.reset}`;
  const n = `${m.length} match${m.length === 1 ? '' : 'es'}`;
  if (srchTyping)
    return lead + `${C.dim}${n} · ${k('⏎')} keep · ${k('esc')} clear${C.reset}`;
  const at = m.indexOf(sel);
  const pos = at >= 0 ? `${at + 1} of ${m.length}` : n;
  return lead + (fits(`${pos} · n next · N prev · ⏎ open · / edit · esc clear`)
    ? `${C.dim}${pos} · ${k('n')} next · ${k('N')} prev · ${k('⏎')} open · ${k('/')} edit · ${k('esc')} clear${C.reset}`
    : `${C.dim}${pos} · ${k('n')}/${k('N')} · ${k('⏎')} open · ${k('esc')}${C.reset}`);
}
// One key while a search is up. Returns a choice to finish with, or null.
function searchKey(key) {
  const bs = key === '\x7f' || key === '\b';
  const shorter = () => [...srchQ].slice(0, -1).join('');
  if (key === '\x1b' || key === '\x03') { srchQ = null; return null; }
  if (key === '\x1b[A') { moveGrid('up'); return null; }
  if (key === '\x1b[B') { moveGrid('down'); return null; }
  if (key === '\x1b[C') { moveGrid('right'); return null; }
  if (key === '\x1b[D') { moveGrid('left'); return null; }
  if (srchTyping) {
    // Locks only onto something: with nothing matching there is nothing for n or ⏎ to do,
    // and a locked prompt you have to unlock to fix a typo is one key worse than this.
    if (key === '\r' || key === '\n') { if (srchMatches().length) srchTyping = false; return null; }
    if (bs) { if (!srchQ) srchQ = null; else { srchQ = shorter(); srchFirst(); } return null; }
    // Every printable key, digits and the card verbs included — that is the point of the
    // typing step. A pasted run arrives as one token and goes in whole. Any other control
    // or escape sequence (a function key, ^T) is dropped rather than typed or obeyed.
    if (key.startsWith('\x1b')) return null;
    const t = [...key].filter(ch => ch >= ' ' && ch !== '\x7f').join('');
    if (t) { srchQ += t; srchFirst(); }
    return null;
  }
  // LOCKED. n / N step, ⏎ opens, / or ⌫ go back to editing; q and ` clear the search
  // before they would leave the grid — one back-out at a time. Everything else is inert.
  if (key === 'q' || key === '\x60') { srchQ = null; return null; }
  if (key === '/') { srchTyping = true; return null; }
  if (bs) { srchTyping = true; srchQ = shorter(); srchFirst(); return null; }
  if (key === '\r' || key === '\n') { srchQ = null; return openSelected(); }
  // A run of keys in one read (`nn` typed fast) is each of them, in order.
  for (const ch of key) {
    if (ch === 'n' || ch === 'N') { const i = stepMatch(srchMatches(), sel, ch === 'n' ? 1 : -1); if (i >= 0) sel = i; }
    else if (ch === 'k') moveGrid('up');
    else if (ch === 'j') moveGrid('down');
    else if (ch === 'l') moveGrid('right');
    else if (ch === 'h') moveGrid('left');
  }
  return null;
}
// What ⏎ does to the selected item — the same from a search as without one.
function openSelected() {
  const it = items[sel];
  if (it?.newCard) { checkouts = discoverCheckouts(); pickSel = 0; mode = 'picker'; return null; }
  if (it?.card) return cardChoice(it.card);
  if (it?.freeWt) return freeWtOpen(it.freeWt);
  return null;
}
function jumpKey(key) {
  const digit = key.length === 1 && key >= '1' && key <= '9';
  if (!jumpStage) {                                   // only ^F opens a chord
    if (key !== '\x06') return null;
    jumpStage = 'first'; jumpProj = ''; return 'handled';
  }
  if (key === '\x1b' || key === '\x03' || key === '\x06') {   // esc / ^C / ^F cancels
    jumpStage = null; jumpProj = ''; return 'handled';
  }
  if (jumpStage === 'first') {
    if (digit) { jumpProj = key; jumpStage = 'proj'; return 'handled'; }
    if (key === 's' || key === 'S') { jumpStage = 'grid'; return 'handled'; }
    if (key === 'p' || key === 'P') { jumpStage = null; return 'projects'; }
    jumpStage = null; return 'handled';               // anything else aborts the chord
  }
  if (jumpStage === 'grid') {                         // ^F s <p>
    jumpStage = null;
    return digit ? `jump:${key}` : 'handled';
  }
  const p = jumpProj;                                 // 'proj': what to open in project p
  jumpStage = null; jumpProj = '';
  if (digit) return `jumps:${p}:${key}`;
  if (key === 'm' || key === 'M' || key === '\r' || key === '\n') return `jumpm:${p}`;
  if (key === 's' || key === 'S') return `jump:${p}`;
  return 'handled';
}

function moveGrid(d) {
  const nc = drawn.nc;
  let n = sel;
  if (d === 'left') n--; else if (d === 'right') n++;
  else if (d === 'up') n -= nc; else if (d === 'down') n += nc;
  if (n >= 0 && n < items.length) sel = n;
}

// ── mouse (SGR) ─────────────────────────────────────────────────────────────
// ESC [ < btn ; x ; y (M=press | m=release). Left click = btn 0.
function parseMouse(key) {
  const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(key);
  return m ? { button: +m[1], x: +m[2], y: +m[3], press: m[4] === 'M' } : null;
}
function onKey(key) {
  const mev = parseMouse(key);
  if (mev) {
    if (mode === 'grid' && !gSettings && mev.press && mev.button === 0 && !confirmKill && !confirmWt && !confirmReopen) {
      const idx = drawn.at(mev.x, mev.y);
      if (idx >= 0 && idx < items.length) {
        sel = idx;
        const it = items[sel];
        if (it?.newCard) { checkouts = discoverCheckouts(); pickSel = 0; pickFresh = false; mode = 'picker'; render(); }
        else if (it?.card) { const c = cardChoice(it.card); if (c) return finish(c); render(); }
        else if (it?.freeWt) { const c = freeWtOpen(it.freeWt); if (c) return finish(c); render(); }
      }
    }
    return;   // swallow other mouse events (release, scroll, non-grid modes, misses)
  }
  // SINCE YOU LEFT: the first key after an absence wakes the card and is not acted on (above);
  // Esc puts a shown card away when nothing else on the screen is asking for one.
  if (mode === 'grid' && sinceCheck('key')) { render(); return; }
  if (mode === 'grid' && sinceCard && key === '\x1b' && srchQ == null && !confirmKill && !confirmWt && !confirmReopen && !gSettings && !jumpStage) {
    sinceCard = null; render(); return;
  }
  if (mode === 'grid') {
    // The outcome of the last removal is cleared by the NEXT key, not by the poll — the
    // same rule the stack screen uses for sMsg. The poll redraws four times a second and
    // would blink a refusal off the screen before it could be read; a key is the signal
    // that it HAS been read. Set later in this same call, so the press that produces a
    // message keeps it.
    if (!confirmWt && !confirmKill) wtRmMsg = '';
    if (gSettings) {                                 // per-session auto-nudge toggles
      const names = cards.map(c => c.name);
      if (key === '\x1b' || key === '\x03' || key === 'q' || key === '\x60') gSettings = false;
      else if (key === '\x1b[A' || key === 'k') gSetSel = Math.max(0, gSetSel - 1);
      else if (key === '\x1b[B' || key === 'j') gSetSel = Math.min(Math.max(0, names.length - 1), gSetSel + 1);
      else if (key === ' ' || key === '\r' || key === '\n') { const n = names[gSetSel]; if (n) cycleSessPush(n); }
      else if (key === 'r' || key === 'R') {
        const n = names[gSetSel];
        if (n) { renameOld = n; renameInput = n; renameMsg = ''; mode = 'rename'; gSettings = false; }
      }
      else if (key === 'l' || key === 'L') {
        const n = names[gSetSel];
        if (n) { labelFor = n; labelInput = labelOf(n); mode = 'label'; gSettings = false; }
      }
      render(); return;
    }
    if (confirmReopen) {
      if (key === 'y' || key === 'Y') reopenAllLost(confirmReopen);
      confirmReopen = null;
      buildItems(); render(); return;
    }
    if (confirmKill) {
      if (key === 'y' || key === 'Y') {
        const w = cards.find(c => c.name === confirmKill)?.workers;
        if (w?.total) stopSubLead(confirmKill); else killSession(confirmKill);
        confirmKill = null; buildItems();
      }
      else confirmKill = null;
      render(); return;
    }
    if (confirmWt) {
      // Forcing takes a DIFFERENT key, not a second 'y'. A second y on a prompt that
      // just refused is a reflex, and this particular one throws away real work.
      const said = confirmWt.force ? (key === 'f' || key === 'F') : (key === 'y' || key === 'Y');
      if (said) {
        // ASYNCHRONOUS, and the prompt closes immediately. This used to run
        // execFileSync, which on a checkout with a real node_modules meant the whole TUI
        // stopped for the better part of a minute — no key, no poll, no redraw, with the
        // "this can take a minute" banner frozen on screen. The card carries the state
        // now (see freeCardLines), so there is nothing left for a modal to hold on to and
        // holding one would only stop the user moving while they wait.
        const wt = confirmWt.path, force = confirmWt.force, wtBranch = confirmWt.branch;
        confirmWt = null;
        wtRmMsg = '';
        beginRemoveWorktree(wt, force, (res) => {
          // THE REFUSAL REOPENS THE PROMPT, IN FORCE MODE — it does not become a line of
          // text. git declining a dirty tree is the guard, not an obstacle, and the answer
          // to it is one keystroke (`f`), so the refusal has to arrive as the thing that
          // takes that keystroke. The first cut of this async version put the message on
          // the grid's message line saying "x then f to force", and that was a lie I only
          // found by driving it: `x` opens a FRESH prompt whose force flag is false, so `f`
          // there cancels instead of forcing. The two-step is exactly the one this screen
          // always had — y, refusal, f — it just now arrives a second after the key.
          //   Not if another prompt has opened in the meantime: a modal that replaces the
          // one you are reading would take your keystroke for a different worktree.
          if (!res.ok && res.kept) wtRmMsg = res.msg;      // somebody is in it: nothing to force
          else if (!res.ok) {
            if (!confirmWt && !confirmKill && mode === 'grid' && !gSettings)
              confirmWt = { path: wt, branch: wtBranch, msg: res.msg, force: true };
            else
              wtRmMsg = `${path.basename(wt)}: ${res.msg} — press x on it again to force`;
          }
          buildItems();
          if (mode === 'grid' && !gSettings) render();
        });
        buildItems();
      } else confirmWt = null;
      render(); return;
    }
    if (srchQ != null) { const c = searchKey(key); if (c) return finish(c); render(); return; }
    {                                                // ^F jump chord (see jumpKey)
      const j = jumpKey(key);
      if (j) { if (j !== 'handled') return finish(j); render(); return; }
    }
    if (key === '\x03' || key === 'q' || key === '\x60') {
      if (SUB) { leaveSub(); render(); return; }        // up one level, not out of the project
      return finish('back');
    }
    if (key === '\x1b[A' || key === 'k') moveGrid('up');
    else if (key === '\x1b[B' || key === 'j') moveGrid('down');
    else if (key === '\x1b[C' || key === 'l') moveGrid('right');
    else if (key === '\x1b[D' || key === 'h') moveGrid('left');
    // ⇧+hjkl: reorder — move the selected session's card. Persisted, because this
    // order IS the fleet's numbering: the digits, 1-9, `Ctrl-f <p> <s>` and ⇧←→ all
    // count these cards, and they have to keep meaning the same session.
    else if (key === 'H' || key === 'L' || key === 'K' || key === 'J') {
      const it = items[sel];
      // Not in a sub-grid: the order file is the TOP grid's numbering, and writing it from
      // a list of four children would drop every other session out of it.
      if (it?.card && !SUB) {
        const nc = drawn.nc;
        const delta = key === 'H' ? -1 : key === 'L' ? 1 : key === 'K' ? -nc : nc;
        const ni = reorderSession(it.card.name, delta);
        buildItems(); if (ni >= 0) sel = ni;      // cards lead `items`, so index == index
      }
    }
    else if (SUB && (key === 'n' || key === 'N' || key === 'w' || key === 'W')) {
      wtRmMsg = `this is ${SUB}'s sub-grid — its workers are spawned by ${SUB} (fleet-spawn from its worktree); \` goes back up`;
    }
    else if (key === 'n') { checkouts = discoverCheckouts(); pickSel = 0; pickFresh = false; mode = 'picker'; }
    else if (key === 'N') { checkouts = discoverCheckouts(); pickSel = 0; pickFresh = true; mode = 'picker'; }
    // w = a brand-new WORKTREE (n/N start a session in one that already exists).
    else if (key === 'w' || key === 'W') {
      const repo = mainRepo();
      const agents = installedAgents();
      const def = process.env.CLAUDE_FLEET_AGENT || 'claude';
      wtFields = { name: '', branch: '', from: repo ? currentBranch(repo) : '',
                   agent: agents.includes(def) ? def : (agents[0] || 'claude') };
      wtSel = 0; wtBusy = false;
      wtMsg = repo ? '' : 'this project has no git checkout — nothing to branch from';
      mode = 'newwt';
    }
    else if (key === 'x' || key === 'X') {
      const it = items[sel];
      if (it?.card) confirmKill = it.card.name;
      else if (it?.freeWt) {
        // ONE REMOVAL PER WORKTREE, AND PARALLEL ACROSS DIFFERENT ONES — decided by
        // measurement rather than by folklore. Two `git worktree remove` calls at once in
        // one repo were expected to collide on a lock; on git 2.55 they do not, and neither
        // does the same worktree twice (6000-file checkouts, both reported ok, no leftover
        // administrative entries). So parallel is allowed for different worktrees, which is
        // what someone tidying up three at once actually wants and what the per-card state
        // now makes legible.
        //   The SAME worktree is still refused, and not for git's sake: a second press
        // cannot make it any more removed, it spawns a child whose only possible output is
        // a confusing message about a worktree that is already going away, and on an older
        // git than the one measured here it is the case most likely to race. Refusing costs
        // a keystroke and says why.
        if (it.freeWt.removing) wtRmMsg = `already removing '${path.basename(it.freeWt.path)}' — it will disappear when git finishes`;
        else confirmWt = { path: it.freeWt.path, branch: it.freeWt.branch, msg: '', force: false };
      }
    }
    // R: every lost card in this fleet back, each on its own conversation (see reopenAllLost).
    else if (key === 'R') {
      const lost = cards.filter(c => c.lost).map(c => c.name);
      if (lost.length) confirmReopen = lost;
      else wtRmMsg = 'no lost sessions in this fleet — R reopens the ones a crash or a shutdown took';
    }
    else if (key === 's' || key === 'S') { const it = items[sel]; if (it?.card) { schedFor = it.card.name; schedInput = ''; mode = 'schedule'; } }
    else if (key === 'p') { const it = items[sel]; if (it?.card) pauseSession(it.card.name); }
    else if (key === 'P') { const it = items[sel]; if (it?.card) resumeSession(it.card.name); }
    // t = the sTack screen. s/S are schedule and n/N are new, so this is the free key
    // nearest the rest of the grid's verbs. It leaves this project's grid entirely —
    // the stack lists every project's sessions, which is the point of it.
    else if (key === 't' || key === 'T' || key === '\x18') return finish('stack');
    // ^T / ^N — the SAME keys as inside a session, so the chord doesn't change meaning
    // depending on which screen you're looking at. ^X likewise now carries the stack
    // here, matching tmux; plain `t` keeps it too, since no tab wants that letter.
    // An empty choice means the tab could not be opened (no editor, no tmux). Staying
    // on the grid is the honest outcome; finishing with '' would quit the screen.
    else if (key === '\x14') { const c = tabChoice('term'); if (c) return finish(c); render(); return; }
    else if (key === '\x0e') { const c = tabChoice('edit'); if (c) return finish(c); render(); return; }
    else if (key >= '1' && key <= '9') {              // insta-jump: digit -> that card
      const it = items[Number(key) - 1];
      if (it?.card) { sel = Number(key) - 1; const c = cardChoice(it.card); if (c) return finish(c); }
      else if (it?.freeWt) { sel = Number(key) - 1; const c = freeWtOpen(it.freeWt); if (c) return finish(c); }
    }
    else if (key === '\x10' || key === 'Q') return finish('projects');  // ^P (or Q) -> Projects
                                                     // Q works even before zellij's Ctrl-p unbind applies
    else if (key === ',') {                          // per-session auto-nudge settings
      gSettings = true;
      const it = items[sel]; const i = it?.card ? cards.findIndex(c => c.name === it.card.name) : 0;
      gSetSel = i >= 0 ? i : 0;                      // land on the session you had selected
    }
    else if (key === '/') { srchQ = ''; srchTyping = true; }
    else if (key === '\r' || key === '\n') { const c = openSelected(); if (c) return finish(c); }
    render();
  } else if (mode === 'picker') {
    if (key === '\x1b' || key === '\x03' || key === 'q' || key === '\x60') { mode = 'grid'; render(); return; }
    if (key === '\x1b[A' || key === 'k') pickSel = Math.max(0, pickSel - 1);
    else if (key === '\x1b[B' || key === 'j') pickSel = Math.min(checkouts.length - 1, pickSel + 1);
    else if ((key === '\r' || key === '\n') && checkouts.length) {
      nameCwd = checkouts[pickSel]; enterNamePrompt();
    }
    render();
  } else if (mode === 'nameprompt') {
    if (key === '\x1b' || key === '\x03' || key === '\x60') { mode = 'picker'; render(); return; }
    // THE LIST HAS FOCUS OR THE NAME DOES, never both: a digit is a legal character in a
    // session name (`api-2`), so digits pick a row only once ↓ has moved onto the list.
    const shown = Math.min(9, parked.length);
    if (key === '\x1b[B' && shown) { parkSel = Math.min(shown - 1, parkSel + 1); render(); return; }
    if (key === '\x1b[A' && parkSel >= 0) { parkSel -= 1; render(); return; }
    if (parkSel >= 0) {
      if (key === '\r' || key === '\n') return finish(`attach${US}${parked[parkSel].name}`);
      if (key >= '1' && key <= '9' && +key <= shown) return finish(`attach${US}${parked[+key - 1].name}`);
      render(); return;
    }
    if (key === '\r' || key === '\n') {
      // Only detour through the agent screen when there is actually a choice.
      if (installedAgents().length > 1) {
        // Start on the project's default (CLAUDE_FLEET_AGENT, from the projects file's
        // 4th column) rather than always on claude, so a project set up for opencode
        // doesn't make you re-pick it every single time.
        const def = process.env.CLAUDE_FLEET_AGENT || 'claude';
        const i = installedAgents().indexOf(def);
        agentSel = i >= 0 ? i : 0;
        mode = 'agentpick'; render(); return;
      }
      const name = nameInput.trim() || path.basename(nameCwd);
      return finish(`${pickFresh ? 'newfresh' : 'new'}${US}${nameCwd}${US}${name}`);
    }
    else if (key === '\x7f' || key === '\b') nameInput = nameInput.slice(0, -1);
    else if (key.length === 1 && key >= ' ' && key !== '.' && key !== ':') nameInput += key;
    render();
  } else if (mode === 'agentpick') {
    const agents = installedAgents();
    if (key === '\x1b' || key === '\x03' || key === '\x60') { mode = 'nameprompt'; render(); return; }
    if (key === '\x1b[A' || key === 'k') agentSel = Math.max(0, agentSel - 1);
    else if (key === '\x1b[B' || key === 'j') agentSel = Math.min(agents.length - 1, agentSel + 1);
    else if (key === '\r' || key === '\n') {
      const name = nameInput.trim() || path.basename(nameCwd);
      const agent = agents[agentSel] || 'claude';
      return finish(`${pickFresh ? 'newfresh' : 'new'}${US}${nameCwd}${US}${name}${US}${agent}`);
    }
    render();
  } else if (mode === 'newwt') {
    const rows = wtRows();
    const f = rows[wtSel]?.key || 'name';
    if (key === '\x1b' || key === '\x03' || key === '\x60') { mode = 'grid'; wtFields = null; wtMsg = ''; render(); return; }
    if (key === '\x1b[A' || key === '\x1b[Z') wtSel = (wtSel + rows.length - 1) % rows.length;
    else if (key === '\x1b[B' || key === '\t') wtSel = (wtSel + 1) % rows.length;
    else if (f === 'agent' && (key === '\x1b[C' || key === '\x1b[D' || key === ' ')) {
      const agents = installedAgents();
      const i = Math.max(0, agents.indexOf(wtFields.agent));
      wtFields.agent = agents[(i + (key === '\x1b[D' ? agents.length - 1 : 1)) % agents.length];
    }
    else if (key === '\r' || key === '\n') {
      const name = (wtFields.name || '').trim();
      if (!name) { wtMsg = 'a name is required'; render(); return; }
      // `git worktree add` fetches when the base has an upstream, and the session
      // then has to boot — both block this process, so SAY so before starting rather
      // than freezing on a form that looks like it ignored the keystroke.
      wtMsg = ''; wtBusy = true; render();
      const res = createWorktree({
        name,
        branch: (wtFields.branch || '').trim() || name,
        from: (wtFields.from || '').trim(),
        agent: wtFields.agent || '',
      });
      wtBusy = false;
      if (res.ok) return finish(`attach${US}${res.session}`);
      wtMsg = res.msg;
    }
    else if (key === '\x7f' || key === '\b') wtFields[f] = (wtFields[f] || '').slice(0, -1);
    else if (f !== 'agent') { const t = typedText(key); if (t) wtFields[f] += t; }
    render();
  } else if (mode === 'label') {
    if (key === '\x1b' || key === '\x03' || key === '\x60') { mode = 'grid'; gSettings = true; labelFor = null; render(); return; }
    if (key === '\r' || key === '\n') {
      setLabel(labelFor, labelInput);
      labelFor = null; labelInput = ''; mode = 'grid'; gSettings = true; buildItems();
    }
    else if (key === '\x7f' || key === '\b') labelInput = labelInput.slice(0, -1);
    else { const t = typedText(key); if (t) labelInput += t; }
    render();
  } else if (mode === 'rename') {
    if (key === '\x1b' || key === '\x03' || key === '\x60') {
      mode = 'grid'; gSettings = true; renameOld = null; renameMsg = ''; render(); return;
    }
    if (key === '\r' || key === '\n') {
      const res = doRename(renameOld, renameInput);
      if (res.ok) { renameOld = null; renameInput = ''; renameMsg = ''; mode = 'grid'; gSettings = true; buildItems(); }
      else renameMsg = res.msg;
    }
    else if (key === '\x7f' || key === '\b') renameInput = renameInput.slice(0, -1);
    else if (key.length === 1 && key >= ' ' && key !== '.' && key !== ':') renameInput += key;
    render();
  } else if (mode === 'schedule') {
    if (key === '\x1b' || key === '\x03' || key === '\x60') { mode = 'grid'; schedFor = null; render(); return; }
    else if (key === '\r' || key === '\n') {
      const parts = schedInput.split('|');
      const whenStr = (parts[0] || '').trim();
      if (whenStr === '') {                 // empty time -> cancel any pending schedule
        cancelSchedule(schedFor); mode = 'grid'; schedFor = null; buildItems();
      } else {
        const msg = (parts[1] || 'continue').trim() || 'continue';
        if (schedule(schedFor, whenStr, msg)) { mode = 'grid'; schedFor = null; buildItems(); }
        // invalid time -> stay in schedule mode so they can fix it
      }
    } else if (key === '\x7f' || key === '\b') {
      schedInput = schedInput.slice(0, -1);
    } else if (key.length === 1 && key >= ' ') {
      schedInput += key;
    }
    render();
  }
}

// ── debug: parse a time string and exit ───────────────────────────────────
{
  const wi = process.argv.indexOf('--when');
  if (wi !== -1) {
    const at = parseWhen(process.argv[wi + 1]);
    console.log(at ? `${at}  -> ${clockLabel(at)}  (${new Date(at * 1000).toLocaleString()})` : 'null (unparseable)');
    process.exit(0);
  }
}

// ── debug: print discovered checkouts and exit ────────────────────────────
if (process.argv.includes('--checkouts')) {
  console.log(`scope Z=${Z} (base=${Zbase})`);
  console.log('roots:', discoverRoots().map(r => r.replace(HOME, '~')).join(', '));
  // UNABBREVIATED, and its own line: this is the checkout `w` runs fleet-spawn in, and
  // the whole reason it is printed is that it used to answer a LINKED WORKTREE — which
  // looks entirely reasonable in a list and makes every create fail the nesting guard.
  console.log('main repo:', mainRepo());
  const cks = discoverCheckouts();
  console.log('checkouts:\n' + (cks.length ? cks.map(c => '  ' + c).join('\n') : '  (none)'));
  process.exit(0);
}

// ── the fleet's CARD ORDER, one session per line (master excluded) ────────
// The single source of that order. bin/ghostfleet resolves `Ctrl-f <p> <s>` through
// this and mirrors it onto the tmux server for fleet-cycle, so every consumer counts
// the same cards the screen shows — "session 2" cannot mean two different sessions
// depending on how you got there. Deliberately does NOT call gather(): it needs
// names, not a capture-pane round trip per session.
if (process.argv.includes('--order')) {
  // The TOP grid's cards, and only those: a sub-worker is drawn inside its sub-lead's grid,
  // so counting it here would make `Ctrl-f <p> <s>` and the digits disagree about which
  // session is number 3. A child whose parent is not on the fleet is drawn at the top, so
  // it is counted at the top.
  const live = tmuxList();
  const liveNames = new Set(live.map(s => s.name));
  const nested = n => { const p = parentOf(n); return !!p && p !== n && liveNames.has(p); };
  const names = applyOrder(live.filter(s => !isLead(s.name) && !nested(s.name))).map(s => s.name);
  if (names.length) console.log(names.join('\n'));
  process.exit(0);
}

// ── json (machine-readable) mode ──────────────────────────────────────────
// docs/mobile.md §4. The wire format the phone renders from, and the whole reason it is
// THIS file: a second implementation of "what is this session doing" would drift from
// the grid's, and the grid's is the one with the scars. Everything here comes from
// gather() and statusCounts() — the same two calls the TUI draws from — so the phone and
// the grid cannot disagree about a fleet.
//
// The fields are exactly what cardLines() consumes, and nothing else. No cwd (the card
// never shows it), no pid out of the schedule marker: a field the TUI does not render is
// a field nothing keeps honest.
//
// UNTRUNCATED, which is the point. --plain clips the branch to 26 columns and the
// message to 44 and pads both, so a consumer of that text cannot tell an elided branch
// from a real one — `feat/rate-limit-beside-fo…` is a plausible branch name. These are
// the values as computed.
//
// Checked BEFORE --plain so `--json --plain` gives the parseable one: a caller that
// passed both wants a machine to read the result, and a caller that wanted the table
// would not have asked for json.
// AND IT IS AWAITED RATHER THAN console.log'd. process.exit() DISCARDS a pending stdout
// write, and on macOS a pipe is asynchronous — so `console.log(json); process.exit(0)`
// truncates at the 64KB pipe buffer with no error on either side. Measured on this
// machine: 200 000 bytes written, 65 536 received, the JSON stopping mid-string. It is
// reachable because `msg` has no length bound (it is a whole assistant turn), and it
// fails as unparseable garbage rather than as a missing field — the reader cannot even
// tell it was truncated. --plain is not exposed to this: its message column is clipped
// to 46, so a row is ~126 bytes and you would need 500 sessions to fill the buffer.
//   The await is also what keeps the module body from falling through into the TUI,
// which is what a bare write-with-callback would do.
//
// AND IT IS THE ONE CALLER THAT ASKS FOR THE LEAD. The TUI is drawn from inside master,
// so its own card would be redundant there; a phone is inside nothing and master was
// therefore unreachable from it — reported by the person using the app as "it's not
// opening the main agent, just the sessions". gather({lead:true}) puts it first; the TUI
// and --plain still call gather() and are byte-for-byte what they were.
if (JSON_OUT) {
  const rows = gather({ lead: true, sub: SUB_ARG });
  await new Promise(res => process.stdout.write(JSON.stringify({
    project: Z,
    profile: PROFILE,
    // Whose sub-grid this is (--sub), or null for the top one. Echoed so a client can tell
    // a sub-grid it asked for from a top grid it got because that sub-lead has gone.
    sub:     SUB_ARG && rows.length ? SUB_ARG : null,
    // COUNTED OVER THESE CARDS, lead included — `counts` is a fold over `cards` and
    // nothing else, which is the only definition that cannot drift: web/grid.js's
    // countsFrom() folds the same array in the client, and the suite asserts the two
    // agree on every fixture. Excluding the lead from one fold and not the other is how
    // the header starts lying. It also answers the question the phone exists to ask
    // (§1: "is anything blocked on me") — a lead sitting on a permission prompt is the
    // most important `need_you` on the fleet, and reporting "0 need you" over it would be
    // the summary lying at exactly the glance you would act on. The TUI's header counts
    // no lead because the TUI's cards contain none: one rule, two card lists.
    counts: statusCounts(rows),
    cards: rows.map(c => ({
      name:     c.name,           // what fleet-send / fleet-read address
      // '' means unlabelled internally; on the wire that is null, so "is this card
      // titled by a label" is one test for the client rather than two.
      label:    c.label || null,
      // The nine-value vocabulary, verbatim and uncollapsed — need-you, working, ready,
      // parked, idle, starting, unknown, limit, interrupted. `unknown` in particular is
      // NOT idle: it means the agent's adapter has no validated busy detector and we
      // genuinely cannot tell, and a client that renders it as a confident green dot
      // undoes the one thing this status layer is for.
      status:   c.status,
      // `mod` when the session's own plugin wrote `status` (mods/ghostfleet), `pane`
      // when it was read off the screen. Lets the phone and a reader of --json tell an
      // exact state from an inferred one without a second producer.
      status_from: c.statusFrom || 'pane',
      // A sub-lead's card status: the busiest of itself and its team (teamStatusOf), which
      // is what every card renderer and every count draws from. null on a session with no
      // workers and on the head of a sub-grid. `status` stays the session's OWN state,
      // because the phone's session screen reads it as "is this pane busy" — the thinking
      // dots, the answer-a-question flow — and a lead at its prompt is not busy.
      team_status: c.teamStatus || null,
      folder:   c.folder,
      branch:   c.branch,
      agent:    c.agent,          // the card only draws it when != claude
      // A switch to another agent waiting on this session's turn (lib/agent-switch.sh), as the
      // card's own line says it: `codex` or `codex (<model>)`, null when none is pending. The
      // phone's session header shows it beside the agent, since the line it rides in on the
      // card (`msg`) is not drawn there.
      switching: c.switchingTo || null,
      // The PR number for this session's branch, as a STRING and null when unknown.
      // A string because it is an identifier that gets printed, never arithmetic — and
      // because JSON's number type invites a client to reformat it. Unknown is null and
      // means exactly "we could not tell": no gh, no network, no PR and a cold cache all
      // land here, and the card draws as it did before this field existed.
      pr:       c.pr || null,
      msg:      c.msg,
      opens:    c.opens || null,  // Claude's own question before it starts: 'consent' or 'mode' (lib/org-dialog.mjs)
      age:      c.age,            // seconds since the last transcript write (a lost card: since it died); null = unknown
      // ── THE TWO STATES THAT ARE NOT STATUSES, AND WERE NOT ON THE WIRE ──────
      // `exited` and `asleep` ride beside the status because the nine statuses describe
      // what a RUNNING agent is doing. Both were computed on the card and neither was
      // copied into --json, which is the only thing the phone ever sees — so a hibernated
      // session reached the client as an ordinary card with a stale status, and the
      // "asleep — tap to wake" line the client already knows how to draw had nothing to
      // trigger it. The field existed at both ends and nothing carried it between them.
      exited:   !!c.exited,
      asleep:   !!c.asleep,
      // Killed by the machine with no marker left (lib/fleet-scan.mjs lostSessions). The
      // phone reopens it with fleet_reopen and dismisses it with fleet_stop.
      lost:     !!c.lost,
      // Prompts waiting for this session's turn to end (fleet-send's queue); 0 = none.
      queued:   c.queued || 0,
      attached: c.attached,
      // The epoch AND the prompt, but not the pid. `@10:30pm` with no way to say WHAT
      // will be sent is half a fact: in the TUI you are one keystroke from the session
      // and can go and look, and on a phone you are not, so the scheduled text is the
      // difference between a card that informs and a card that raises a question it
      // cannot answer. The pid stays out because it identifies a process on one machine
      // and means nothing to a client that isn't on it.
      //   `msg` is emitted WHOLE. It is a user-authored prompt of arbitrary length —
      // the only field here that is — and the card renders one line of it, but clipping
      // it here would be a display decision taken in the wrong layer: §11.3 settled
      // that content is served unredacted and bounded only for transport cost, and the
      // card's own `msg` already works this way. The client clips.
      //   Both paths that write a marker default the text to "continue" and cannot
      // write an empty one, so this is a non-empty string in practice; `?? null` is for
      // a marker that predates the field rather than a case the fleet can produce.
      sched:    c.sched ? { at: c.sched.at, msg: c.sched.msg ?? null } : null,
      limit_at: c.limitAt || null,   // "10:20pm" — when the usage window rolls over
      ...(c.loginReason ? { login_reason: c.loginReason } : {}),
      ...(c.orgStopped ? { org_stopped: true } : {}),   // on the other-organization dialog (lib/org-dialog.mjs)
      // THE ONE FIELD THE TUI'S CARD DOES NOT DRAW, and it is here because the TUI has no
      // lead card to draw it on. Without it a client can only tell the lead apart by
      // comparing the string "master" itself — in the card list, on the session screen,
      // and in front of every destructive button — and a comparison in three places is a
      // comparison that drifts. `fleet-worktrees` already calls this row LEAD.
      //   A boolean on EVERY card, never omitted on the workers: "is this the lead" must
      // be one test, and an absent key reads as false in exactly the same way a real
      // false does, right up until the day it is absent for another reason.
      lead:     c.lead,
      // ── NESTED LEADS ──
      // `parent`: the sub-lead this card reports to, or null. On the top grid it is always
      // null (children are not listed there); on a sub-grid it is set on every card but the
      // first. `workers`: a sub-lead's rollup — {total, need_you, working} — or null for a
      // session with no children, so "is this a sub-lead" is one test for the client.
      parent:   c.parent || null,
      workers:  c.workers || null,
      // true on the one card that heads a sub-grid: it is drawn and tapped as an ordinary
      // session (its message, not its rollup — the rollup is that screen's header).
      sub_head: !!c.subHead,
    })),
    // A sub-grid lists the sub-lead's team and nothing else: a free worktree offered there
    // would start a TOP-level worker from inside somebody's sub-grid.
    free_worktrees: SUB_ARG ? [] : freeWorktrees(),
  }) + '\n', res));
  process.exit(0);
}

// ── the removal refusal, formatted, without a TUI ────────────────────────────
// `fleet-grid.mjs <sock> --wt-remove-msg <worktree-path>` reads git's stderr on stdin and
// prints what the grid would put on its message line. It exists for the reason --plain
// does: the interactive path cannot be driven by the suite, and this is the part of it
// with the scars — a full path pushing the actual reason off the end of the line. The
// suite feeds it real `git worktree remove` stderr and asserts the shaped result.
if (process.argv.includes('--wt-remove-msg')) {
  const wtPath = process.argv[process.argv.indexOf('--wt-remove-msg') + 1] || '';
  // readFileSync(0) rather than stdin events, so this is a real early exit like --plain's
  // and not a callback that lets the TUI start underneath it. An empty stdin is a case
  // worth having: it is what a git that said nothing at all produces.
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch {}
  // writeSync + exit, NOT process.stdout.write(cb) + exit-in-callback. The callback form
  // schedules the exit for later, so execution falls straight through this branch into the
  // TUI bootstrap at the bottom of the file — measured: the first cut of this printed the
  // message AND opened the alt-screen. The --json path can use the callback because it is
  // written to be the last thing that happens; this one is not, so it exits synchronously.
  // One short line, so a partial write is not a concern the way it is for a 200KB payload.
  try { fs.writeSync(1, removeFailMsg(raw, wtPath) + '\n'); } catch {}
  process.exit(0);
}

// ── the removal gate, without a TUI ──────────────────────────────────────────
// `fleet-grid.mjs <sock> --wt-remove-gate <worktree-path>` runs removeGate() — the very
// function x and f wait on before git is started — and prints its refusal, or `ok`. Same
// reason as --wt-remove-msg: the keystroke cannot be driven by the suite, its gate can.
// Exits from the callback, before the TUI bootstrap below can start (setInterval-free: the
// only pending work is the child).
if (process.argv.includes('--wt-remove-gate')) {
  const wtPath = process.argv[process.argv.indexOf('--wt-remove-gate') + 1] || '';
  await new Promise(res => removeGate(wtPath, (why) => {
    try { fs.writeSync(1, (why || 'ok') + '\n'); } catch {}
    res();
  }));
  process.exit(0);
}

// ── plain (non-interactive) mode ──────────────────────────────────────────
if (PLAIN) {
  const rows = gather();
  const { need_you: need, working: work, ready } = statusCounts(rows);
  const held = forYouText(forYouCount());
  console.log(`${need} need you · ${work} working · ${ready} ready${held ? ` · ${held}` : ''}`);
  // AGENT is in the plain table because this is the path used to verify the fleet
  // without drawing the TUI — a status you can't attribute to an agent is not
  // checkable, and "is this session even using the detector I think it is" is the
  // first question when a signal looks wrong.
  console.log(['TAB', 'CHECKOUT', 'BRANCH', 'AGENT', 'STATUS', 'LAST MSG', 'IDLE']
    .map((h, i) => h.padEnd([12, 14, 26, 9, 11, 46, 8][i])).join(''));
  for (const c of rows) {
    // A sub-lead reads here as it does on its card: its team's status in STATUS, the team
    // in LAST MSG, and — when the team lifted it — the lead's own state in IDLE, unclipped
    // because it is the last column.
    const idle = leadAgeText(c, '') ||
      (c.age == null ? '' : (c.status === 'working' ? `busy ${humanAge(c.age)}` : `${humanAge(c.age)} ago`));
    const msg = c.workers?.total && !c.subHead ? rollupText(c.workers) : c.msg;
    console.log([
      clip(c.name, 12).padEnd(12), clip(c.folder, 14).padEnd(14), clip(c.branch, 26).padEnd(26),
      clip(c.agent, 9).padEnd(9),
      // asleep and exited REPLACE the status here, for the reason they ride beside it on a
      // card: the nine statuses say what a RUNNING agent is doing, and neither of these is
      // running. Printing the last status it happened to hold reads as a live session.
      clip(c.lost ? 'lost' : c.asleep ? 'asleep' : c.exited ? 'exited' : (c.teamStatus || c.status), 11).padEnd(11), clip(msg, 44).padEnd(46), idle,
    ].join(''));
  }
  if (!rows.length) console.log('(no sessions)');
  // A REMOVAL IN FLIGHT IS STATE, so the path that exists to check the fleet without
  // drawing it has to show it. One line per worktree and only while it is happening —
  // this is the output people read to answer "is anything wrong", and a worktree whose
  // files are being deleted is the difference between "gone" and "going".
  for (const w of freeWorktrees()) if (w.removing) console.log(`removing: ${path.basename(w.path)}`);
  process.exit(0);
}

// A clicked notification with no attached client drops a jump request here; the
// grid picks it up and auto-attaches that session (fleet-jump writes it).
function checkJump() {
  if (mode !== 'grid') return false;
  const f = path.join(HOME, '.claude', 'fleet-jumps', SOCK);
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); fs.unlinkSync(f); } catch { return false; }
  const [slot, ts] = raw.split('\t');
  // A sub-worker has no card on the top grid but is still a session you can be sent to.
  if (slot && (Date.now() / 1000 - Number(ts || 0)) < 30 && (slot === 'master' || cards.some(c => c.name === slot)
      || (parentOf(slot) && tmuxList().some(t => t.name === slot)))) {
    finish(`attach${US}${slot}`);
    return true;
  }
  return false;
}

// ── project-level screens (projects picker · home · folder browser) ─────────
const SCREEN = (() => { const i = process.argv.indexOf('--screen'); return i >= 0 ? (process.argv[i + 1] || '') : ''; })();
// Project to preselect on the projects screen (the one we just stepped out of),
// so leaving a project returns the cursor to it instead of jumping to the top.
const SELECT = (() => { const i = process.argv.indexOf('--select'); return i >= 0 ? (process.argv[i + 1] || '') : ''; })();
const PROJECTS_CFG = process.env.CLAUDE_FLEET_PROJECTS || path.join(HOME, '.config', 'ghostfleet', 'projects');

// `hl` is the Projects search's look, the grid's cardLines' in every respect: null with no
// search up, otherwise { q, hit, title: [from, to), row1: [from, to) } — the spans of
// `title` and of rows[1] that the query may be marked in (either can be absent). Offsets
// are into those strings as passed; a clipped title just loses the part past the clip.
function boxCard(title, rows, color, sel, hl = null) {
  const t = clip(`─ ${title} `, CW);
  let top = `╭${t}${'─'.repeat(Math.max(0, CW - vis(t)))}╮`;
  const body = [0, 1, 2].map(i => `│ ${padEndV(rows[i] || '', CW - 2)} │`);
  const bot = `╰${'─'.repeat(CW)}╯`;
  const wrap = (s, isTop) => sel ? `${C.bold}${color}${isTop ? C.rev : ''}${s}${C.unrev}${C.reset}` : `${srchWrap(color, hl)}${s}${C.reset}`;
  if (hl?.hit) {
    // ╭ and '─ ' come before the title; '│ ' before a row
    if (hl.title) top = srchMark(top, 3 + hl.title[0], Math.min(1 + t.length, 3 + hl.title[1]), hl.q, sel);
    if (hl.row1 && hl.row1[1] <= CW - 2) body[1] = srchMark(body[1], 2 + hl.row1[0], 2 + hl.row1[1], hl.q, false);
  }
  return [wrap(top, true), wrap(body[0]), wrap(body[1]), wrap(body[2]), wrap(bot)];
}
// ── the Projects banner ──────────────────────────────────────────────────────
// The logo as a sprite: a ghost for a sail (two eye holes, tattered hem), a pennant
// on the mast, a hull under it. Drawn with half-blocks so each terminal row carries
// two pixel rows — at this size that vertical doubling is the whole difference
// between a recognisable ship and a smudge.
const SHIP = [
  '         ▄▄▄▄▄▄█                ',
  '         ▀▀▀▀▀ █                ',
  '          ▄▄███████▄▄▄          ',
  '       ▄██████ ███ ████▄      ▄▀',
  '     ▄██████████████████    ▄▀  ',
  '   ▄██▀▀████▀▀████▀▀███   ▄▀    ',
  '▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▀      ',
  '  ▀▀▀█████████████████▀▀        ',
];
// IN APPLE'S TERMINAL A BLOCK IS SHORTER THAN ITS CELL (lib/pair-qr.mjs has the measure), and what is
// left over, above it, cut the ship into strips. There a full cell is a space on a white background,
// which fills it, and `▀` is `▄` in reverse video: a white cell whose lower half is the window's own
// background, whatever colour that is. `▄` already stands on the cell's bottom edge. The full cell is
// not a white `█` on white, because that terminal has a step that adjusts a text colour to what is behind it.
//   Only there. Every terminal that draws its blocks to the cell's edges gets the bytes it always got:
// in a see-through window the lower half of a reversed cell can show as a patch, for no gain.
//   Inside tmux TERM_PROGRAM is tmux's own, and the bundle id the server was started with is what is left.
const SHORT_BLOCKS = process.env.TERM_PROGRAM === 'Apple_Terminal' || (!!process.env.TMUX && process.env.__CFBundleIdentifier === 'com.apple.Terminal');
const WHITE_BG = '\x1b[48;5;231m';
const shipRow = (l) => `${C.white}${!SHORT_BLOCKS ? l : l.replace(/█+|▀+/g, (run) => (run[0] === '█'
  ? `${WHITE_BG}${' '.repeat(run.length)}\x1b[49m` : `${C.rev}${'▄'.repeat(run.length)}${C.unrev}`))}${C.reset}`;
// Costs eight rows, a real bite out of a short window — and the cards are the point
// of both screens. Below either threshold, and whenever the `rest` of the frame needs the
// rows, the caller draws its one-line header instead.
function bannerFits(rest = 0) {
  const shipW = Math.max(...SHIP.map(l => l.length));
  return W() >= shipW + 44 && H() >= Math.max(26, SHIP.length + rest);
}
function banner(beside) {
  // Ship first, text immediately to its right. Pinning the ship to the far edge was
  // tried and reads as marooned on a wide terminal: the cards start at the left
  // margin, so a header that starts there too is the only one that looks attached
  // to them.
  const pad = Math.max(0, Math.floor((SHIP.length - beside.length) / 2));
  return SHIP.map((l, i) => ` ${shipRow(l)}   ${beside[i - pad] || ''}`);
}

function readProjects() {
  try {
    return fs.readFileSync(PROJECTS_CFG, 'utf8').split('\n')
      .map(l => l.replace(/\r$/, '')).filter(l => l.trim() && !l.startsWith('#'))
      // Destructure the AGENT column too. Naming one fewer variable than the format
      // has is harmless here (JS drops the extra, unlike shell `read`, which glues it
      // onto the last variable — that exact difference bit fleet-project), but the
      // column has to be READ for the projects screen to be able to show it.
      .map(l => { const [name, p, profile, agent] = l.split('\t');
                  return { name, path: (p || '').replace(/^~/, HOME), profile: profile || 'work',
                           agent: /^[a-z0-9_-]+$/.test(agent || '') ? agent : '' }; })
      .filter(x => x.name && x.path);
  } catch { return []; }
}
// THE PROJECTS A PERSON IS SHOWN: every registered one, less Jarvis's home while Jarvis is
// switched off (lib/jarvis.mjs enabled). Off means gone — a card for that project would be a
// way to start its master, contract and all, around the switch. The file is untouched, so
// enabling brings the card back with its order and its settings.
function visibleProjects() {
  const all = readProjects();
  let m = null;
  try { m = J.enabled() ? null : J.readMarkerFile(); } catch {}
  return m ? all.filter(p => !(p.name === m.name && (p.profile || 'work') === (m.profile || 'work'))) : all;
}
function profileDir(p) { return (!p || p === 'work' || p === 'default') ? path.join(HOME, '.claude') : path.join(HOME, '.claude-' + p); }
// tmux socket for a project — work stays bare cf-<name>; other profiles are
// namespaced so same-named projects don't collide (matches bin/ghostfleet).
function sockOf(proj) { const p = proj.profile; return (!p || p === 'work' || p === 'default') ? 'cf-' + proj.name : 'cf-' + p + '-' + proj.name; }
// Per-session status for a project — the ONE implementation shared by the Projects
// screen (which aggregates it into a count per card) and the stack screen (which lists
// the sessions themselves). Two copies of this would drift, and the two screens
// disagreeing about whether a worker is busy is precisely the bug class this repo keeps
// paying for. Includes master: it's the project's lead session, and stackable.
function sessionStatuses(proj, includeTabs = false) {
  const sock = sockOf(proj);
  let names = [];
  try {
    const o = execFileSync('tmux', ['-u', '-L', sock, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    // TABS ARE FILTERED HERE BY DEFAULT, and the default is the part worth keeping: this
    // is the ONE status reader the Projects cards and the stack screen share, so counting
    // tabs would make a project with a terminal open report a session it does not have.
    //   The original reason was stronger than that, though, and it was about REACH: the
    // stack screen walks every project, so including tabs put every terminal in every
    // project into the picker as an "idle" session you could stack, which is noise you
    // cannot navigate past. What was wanted all along is narrower — your OWN terminal or
    // editor beside your OWN agent — so the caller opts in per project and the stack
    // screen opts in for exactly one: the fleet it was opened from. Other projects' tabs
    // stay hidden, so the objection that closed this door the first time still holds.
    names = o.split('\n').filter(Boolean).filter(n => !isHold(n) && (includeTabs || !isTab(n)));
  } catch { return []; }
  const dir = path.join(profileDir(proj.profile), 'fleet');
  const bySlot = new Map();
  try {
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      try {
        const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (!o.slot || !ownedBy(o, sock, proj.name)) continue;   // scope by socket, not zellij
        const prev = bySlot.get(o.slot);
        if (!prev || (o.ts || 0) > (prev.ts || 0)) bySlot.set(o.slot, o);
      } catch {}
    }
  } catch {}
  // Ring order — master first, then that project's own card order — so the stack lists
  // each project the way its grid and its ⇧←→ ring do, not the way tmux happens to sort.
  const ordered = [
    ...names.filter(n => isLead(n)),
    ...applyOrder(names.filter(n => !isLead(n)).map(name => ({ name })), dir, sock).map(r => r.name),
  ];
  return ordered.map(name => {
    const o = bySlot.get(name);
    const ms = modState(o);                       // the mod's own word first, as on the cards
    const busy = ms ? ms === 'working' : paneBusy(sock, name);
    // intentionally off (marker is namespaced by socket — every project has a `master`)
    if (!busy && fs.existsSync(path.join(dir, sock + '.' + name + '.parked'))) return { sock, name, status: 'parked' };
    if (ms) return { sock, name, status: ms };
    const tmt = o && o.transcript ? mtimeSec(o.transcript) : 0;
    return { sock, name, status: deriveStatus(o ? o.status : '', o ? o.transcript : '', busy, o ? (o.ts || 0) : 0, tmt) };
  });
}
// live sessions for a project (incl master, the lead you land on with ⏎) +
// how many need you / are working
function projectStatus(proj) {
  const ss = sessionStatuses(proj);
  let need = 0, working = 0, parked = 0;
  for (const s of ss) {
    if (s.status === 'parked') parked++;
    else if (s.status === 'need-you') need++;
    else if (s.status === 'working') working++;
  }
  return { need, working, parked, total: ss.length };
}

// projects picker
let pItems = [], pSel = 0;
let pSelInit = false;        // apply --select preselect exactly once (first build)
let pConfirmRemove = null;   // project name awaiting remove confirmation
let pSchedFor = null;        // { proj, sock, dir } — master being scheduled from the projects screen
let pSchedInput = '';        // typed "<time> | <message>" buffer for the above
let pQuitArmed = 0;          // ts of the first ⌃C; a second ⌃C within QUIT_WINDOW fully exits
const QUIT_WINDOW = 2000;    // ms — how long the "press ⌃C again" arming lasts
let pSettings = false;       // settings page open (per-project toggles)
let pSetSel = 0;             // selected row (project) on the settings page
let pSetCol = 0;             // selected column (which setting) on the settings page
let pSetMsg = '';            // what the last experimental toggle answered, shown on its row
// ── `/` FINDS A PROJECT — the grid's search (srchQ above), one screen up ─────────────
// Same two steps and the same keys: `/` opens the prompt and every printable key is query
// (x, s and the digits included — a digit typed into a name must not open project 3); ⏎
// locks it onto a match, and only then are n / N next / previous and ⏎ opens. Esc clears.
// A project answers to the name its card shows AND to its folder's name, which is what you
// type at a shell — both through lib/grid-search.mjs, as the grid's label and session name.
let pSrchQ = null;           // null = no search; otherwise the query ('' just after `/`)
let pSrchTyping = false;     // true = keys type into the query; false = locked, n/N/⏎ act
const pCardOf = (it) => it?.project ? { label: it.project.name, name: path.basename(it.project.path) } : null;
function pSrchMatches() { return pSrchQ ? matchIndices(pItems, pSrchQ, pCardOf) : []; }
function pSrchFirst() { const m = pSrchMatches(); if (m.length) pSel = m[0]; }
// One key while a search is up — the grid's searchKey, on this screen's cursor and open.
// Returns a choice to finish with, or null.
function pSearchKey(key) {
  const bs = key === '\x7f' || key === '\b';
  const shorter = () => [...pSrchQ].slice(0, -1).join('');
  if (key === '\x1b' || key === '\x03') { pSrchQ = null; return null; }
  if (key === '\x1b[A') { pMove('up'); return null; }
  if (key === '\x1b[B') { pMove('down'); return null; }
  if (key === '\x1b[C') { pMove('right'); return null; }
  if (key === '\x1b[D') { pMove('left'); return null; }
  if (pSrchTyping) {
    if (key === '\r' || key === '\n') { if (pSrchMatches().length) pSrchTyping = false; return null; }
    if (bs) { if (!pSrchQ) pSrchQ = null; else { pSrchQ = shorter(); pSrchFirst(); } return null; }
    if (key.startsWith('\x1b')) return null;
    const t = [...key].filter(ch => ch >= ' ' && ch !== '\x7f').join('');
    if (t) { pSrchQ += t; pSrchFirst(); }
    return null;
  }
  // LOCKED. q and ` clear it, as on the grid — this screen has no q of its own, but a key
  // that clears a search on one screen and does nothing one screen up is two rules to learn.
  // Everything that is not a search key is inert.
  if (key === 'q' || key === '\x60') { pSrchQ = null; return null; }
  if (key === '/') { pSrchTyping = true; return null; }
  if (bs) { pSrchTyping = true; pSrchQ = shorter(); pSrchFirst(); return null; }
  if (key === '\r' || key === '\n') {
    pSrchQ = null;
    const it = pItems[pSel];
    return it?.add ? 'addproject' : it?.project ? `project${US}${it.project.name}` : null;
  }
  for (const ch of key) {
    if (ch === 'n' || ch === 'N') { const i = stepMatch(pSrchMatches(), pSel, ch === 'n' ? 1 : -1); if (i >= 0) pSel = i; }
    else if (ch === 'k') pMove('up');
    else if (ch === 'j') pMove('down');
    else if (ch === 'l') pMove('right');
    else if (ch === 'h') pMove('left');
  }
  return null;
}

// ── worker → master auto-nudge (notify-lead) per-project settings ───────────
// The hook (hooks/fleet-event.sh) pings a project's master when a worker finishes
// or needs help, so it drains fleet-inbox. It's gated by markers this page toggles:
//   <sock>.notify-lead-off  — authoritative OFF (wins over everything)
//   <sock>.notify-lead      — per-project ON
//   ~/.config/ghostfleet/notify-lead  — global default ON
// (An env var CLAUDE_FLEET_NOTIFY_LEAD=1 can also turn it on at launch; the OFF
// marker overrides that too. This page can't see the env, so it reports by marker.)
const GLOBAL_NOTIFY = () => path.join(HOME, '.config', 'ghostfleet', 'notify-lead');
function pushState(proj) {
  const dir = path.join(profileDir(proj.profile), 'fleet');
  const sock = sockOf(proj);
  const off = fs.existsSync(path.join(dir, sock + '.notify-lead-off'));
  const on  = fs.existsSync(path.join(dir, sock + '.notify-lead'));
  const glob = fs.existsSync(GLOBAL_NOTIFY());
  if (off)  return { on: false, source: 'off · this project' };
  if (on)   return { on: true,  source: 'on · this project' };
  if (glob) return { on: true,  source: 'on · global default' };
  return { on: false, source: 'off · default' };
}
// Toggle the effective state, always writing an EXPLICIT per-project marker so the
// project's choice is independent of (and survives changes to) the global default.
function togglePush(proj) {
  const dir = path.join(profileDir(proj.profile), 'fleet');
  const sock = sockOf(proj);
  const offP = path.join(dir, sock + '.notify-lead-off');
  const onP  = path.join(dir, sock + '.notify-lead');
  const nowOn = pushState(proj).on;
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  if (nowOn) { try { fs.writeFileSync(offP, ''); } catch {} try { fs.unlinkSync(onP); } catch {} }
  else       { try { fs.writeFileSync(onP, '');  } catch {} try { fs.unlinkSync(offP); } catch {} }
}

// ── global: the EXPERIMENTAL features (lib/experimental.mjs) ────────────────
// One row per feature, below the projects. Flipped through `fleet-experimental` rather than
// by writing the switch here: a feature's switch can have more to do than the file (turning
// Jarvis off stops its session and keeps its conversation), and a second copy of that would
// be the second implementation this repo keeps paying for. Synchronous and bounded — a tmux
// call or two at most.
function toggleExperimental(name) {
  let on = false; try { on = X.enabled(name); } catch {}
  const r = spawnSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-experimental'),
    [on ? 'disable' : 'enable', name], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = `${r.stdout || ''}${r.stderr || ''}`.split('\n').map(l => l.trim()).filter(Boolean);
  pSetMsg = r.status === 0 ? (lines.slice(1).join(' · ') || '') : `failed: ${lines.join(' · ') || r.error || 'no answer'}`;
  pBuild();
}

// ── per-project: ignore the budget ceiling ──────────────────────────────────
// fleet-governor parks every worker at >=--pause-at% of the 5h usage window and
// resumes under --resume%. This marker tells THAT project's governor to stop
// enforcing it — read live each tick (no restart), and flipping it on RELEASES the
// workers the governor parked. Use it when you have extra usage and want the fleet
// to keep going; hand-paused workers stay paused either way.
// The accounts engine reads the same marker (lib/projects.mjs budgetIgnored) and does not
// park this project's workers when every account is spent, either.
function limitFile(proj) { return budgetFile(path.join(profileDir(proj.profile), 'fleet'), sockOf(proj)); }
function ignoreLimit(proj) { return budgetIgnored(path.join(profileDir(proj.profile), 'fleet'), sockOf(proj)); }
function toggleIgnoreLimit(proj) {
  const f = limitFile(proj);
  if (ignoreLimit(proj)) { try { fs.unlinkSync(f); } catch {} }
  else { try { fs.mkdirSync(path.dirname(f), { recursive: true }); } catch {}
         try { fs.writeFileSync(f, ''); } catch {} }
}

// ── per-project: which CLI its master runs ──────────────────────────────────
// The 4th column of the projects file. Read here, written through `fleet-project agent`
// rather than by this file editing the list itself: removeProject and reorderProject
// above rewrite that file too, and a THIRD writer of one format is how the format drifts.
// fleet-project already owns adding and removing rows; setting a column belongs with it.
//
// THE RING IS ASKED FOR, NOT SPELLED. `fleet-agent installed` is the list of agents whose
// binary is actually on this machine, so a fourth one joins the cycle by existing and one
// that is not installed is never offered — space would otherwise set a default that
// leaves the next master dead at `exec agent-here`. '' leads the ring because an absent
// column is what every project has and what the card's agent line keys off.
// installedAgents() is the spawn picker's, defined above — reused rather than copied,
// which is the same reason the ring is asked for instead of spelled. A second cache of
// the same list is the third place a fourth agent would have to be remembered.
function agentRing() { return ['', ...installedAgents().filter(a => a !== 'claude')]; }
function cycleAgent(proj) {
  const ring = agentRing();
  const cur = proj.agent && proj.agent !== 'claude' ? proj.agent : '';
  const next = ring[(Math.max(0, ring.indexOf(cur)) + 1) % ring.length];
  for (const bin of [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-project'), 'fleet-project']) {
    try {
      execFileSync(bin, ['agent', proj.name, next || '--none'],
                   { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      proj.agent = next;              // so the row repaints before the next readProjects()
      return;
    } catch {}
  }
}

// the settings page's columns (rows are projects)
const SETCOLS = [
  { title: 'AUTO-NUDGE', onColor: C.green, toggle: togglePush,
    blurb: `${C.dim}auto-nudge: a worker that finishes or needs help pings its master to drain ${C.reset}${C.bold}fleet-inbox${C.reset}`,
    state: p => { const st = pushState(p); return { on: st.on, label: st.on ? 'on' : 'off' }; } },
  { title: 'BUDGET LIMIT', onColor: C.yellow, toggle: toggleIgnoreLimit,
    blurb: `${C.dim}budget limit: ${C.reset}${C.bold}enforced${C.reset}${C.dim} = governor parks all workers near the 5h usage ceiling · ${C.reset}${C.bold}ignored${C.reset}${C.dim} = keep running (releases its parks)${C.reset}`,
    state: p => { const ig = ignoreLimit(p); return { on: ig, label: ig ? 'ignored' : 'enforced' }; } },
  // The blurb is where the two things a picker must say get said, and this page has one
  // blurb line per column, so they go here rather than beside every row: it applies to
  // the NEXT master (CLAUDE_FLEET_AGENT is read once, when the tmux session is created),
  // and what the non-default choices cost. `fleet-agent caveat` composes that from the
  // registry's measured capability fields, so a fourth agent brings its own warning.
  // "The NEXT one" was true until lib/agent-switch.sh: the running master now moves too,
  // so what the row has to say is WHEN — see switchNote(), drawn on the line under the row.
  // A RING DRAWN AS A RADIO READS AS A DEAD KEY. The other two columns are genuinely
  // binary, so `○`/`●` and a footer that says "toggle" are honest for them; this one
  // cycles through however many agents are installed, and three presses land back on
  // the default — which rewrites the row to three columns, exactly the row a project
  // that was never set has. So a completed lap and an ignored keystroke are the same
  // pixels AND the same bytes on disk: measured from a real screen where a project
  // wanted codex, sat on claude, and looked untouched. `verb` renames the footer for
  // this column and `N/M` in the cell gives the ring a position, so the wrap is
  // something you watch happen rather than something you deduce afterwards.
  { title: 'AGENT', onColor: C.cyan, toggle: cycleAgent, verb: 'cycle',
    blurb: `${C.dim}agent: which CLI this project's master runs — ${C.reset}${C.bold}the running one switches${C.reset}${C.dim} (after its current turn), and switching back resumes its conversation. ${C.reset}${C.yellow}${agentCaveats()}${C.reset}`,
    state: p => {
      const ring = agentRing();
      const a = p.agent && p.agent !== 'claude' ? p.agent : '';
      // Counted only from three, because two states ARE a toggle and `1/2` on one is
      // noise. A claude-only machine has a ring of one and never reaches this branch.
      //   AND ONLY WHEN THE AGENT IS ACTUALLY IN THE RING. A project can name an agent
      // whose binary is not installed here — set on another machine, or uninstalled
      // since — and that agent has no position to report. `Math.max(0, indexOf)` was
      // here and printed `1/3` for it, which is the position of the DEFAULT: a made-up
      // observation, and the one number on this screen a reader would trust. No counter
      // is the honest answer; the name still shows, because the name is configured and
      // the position is measured.
      const i = ring.indexOf(a);
      const pos = (ring.length > 2 && i >= 0) ? ` ${i + 1}/${ring.length}` : '';
      return { on: !!a, label: (a || 'claude') + pos };
    } },
  // THE PROJECT'S MODEL (lib/session-model.sh): what its sessions START on, below a session's
  // own pin (fleet-model) and above the profile default. A ring for the same reason AGENT is
  // one — four states, and a lap lands on "default", which is the row of a project never set —
  // so it carries a position. A model named by hand that is not in the ring shows its name and
  // no position, as AGENT does for an agent that is not installed.
  { title: 'MODEL', onColor: C.cyan, toggle: cycleModel, verb: 'cycle',
    blurb: `${C.dim}model: what sessions start on, ${C.reset}${C.bold}from their next start${C.reset}${C.dim} (new worker, restart, wake) · ${C.reset}${C.bold}fleet-model${C.reset}${C.dim} moves a running one · not master: fleet-model master <m>${C.reset}`,
    state: p => {
      const m = projModel(p), i = MODEL_RING.indexOf(m);
      return { on: !!m, label: (m || 'default') + (i >= 0 ? ` ${i + 1}/${MODEL_RING.length}` : '') };
    } },
  // THE PROJECT'S STANDING RULES (lib/roles.sh): what fleet-spawn puts under every worker's
  // brief. The cell is the count; space hands the terminal to the editor on the file, through
  // fleet-project (one writer), and takes it back. When a change lands is the one thing the
  // count cannot say, so the blurb says it.
  { title: 'RULES', onColor: C.cyan, toggle: editRules, verb: 'edit',
    blurb: `${C.dim}rules: what fleet-spawn puts under ${C.reset}${C.bold}every${C.reset}${C.dim} worker's brief in this project, one per line — space opens your editor on them. A change reaches workers spawned after it, not the running ones. Role texts (--role verifier|gate): fleet-project role <p>${C.reset}`,
    state: p => { const n = projRules(p); return { on: n > 0, label: n ? `${n} rule${n === 1 ? '' : 's'}` : 'none' }; } },
  // TWO OF THE BOUNDARIES (lib/boundary.sh), both OFF by default: a worker merging a PR, and an
  // agent approving another session's permission dialog. Project-wide here; the one-session
  // form (the sub-master of its task) is `fleet-project set … --session <s>`. Written
  // through fleet-project, like AGENT, so the markers have one writer.
  { title: 'WORKERS MERGE', onColor: C.red, toggle: p => toggleBoundary(p, 'workers-merge'),
    blurb: `${C.dim}workers can merge: ${C.reset}${C.bold}on${C.reset}${C.dim} = a worker in a linked worktree may merge a PR itself · ${C.reset}${C.bold}off${C.reset}${C.dim} = only the lead merges (default)${C.reset}`,
    state: p => { const on = boundaryOn(p, 'workers-merge'); return { on, label: on ? 'on' : 'off' }; } },
  { title: 'AGENTS APPROVE', onColor: C.red, toggle: p => toggleBoundary(p, 'agents-approve'),
    blurb: `${C.dim}agents can approve tool calls: ${C.reset}${C.bold}on${C.reset}${C.dim} = fleet-answer may send a yes to a worker's permission dialog · ${C.reset}${C.bold}off${C.reset}${C.dim} = a human approves (default). Jarvis always asks you.${C.reset}`,
    state: p => { const on = boundaryOn(p, 'agents-approve'); return { on, label: on ? 'on' : 'off' }; } },
  // THE MERGE LINE (lib/merge-line.mjs): reviewed PRs wait and go in together. The cell says when a batch
  // starts, because "on" alone reads as "merged at once".
  { title: 'MERGE LINE', onColor: C.green, toggle: p => toggleBoundary(p, 'merge-line'),
    blurb: `${C.dim}merge line: ${C.reset}${C.bold}on${C.reset}${C.dim} = reviewed PRs wait in a line (fleet-batch add <pr>), are tested together and merged when green · ${C.reset}${C.bold}off${C.reset}${C.dim} = each is merged by hand (default). When a batch starts: fleet-project set <p> merge-line-size|merge-line-minutes${C.reset}`,
    state: p => { const s = mergeLineOf(path.join(profileDir(p.profile), 'fleet'), sockOf(p)); return { on: s.on, label: s.on ? `on · ${s.size} or ${s.minutes}m` : 'off' }; } },
  // THE REVIEW GATE (lib/review-gate.sh): the boundary that DRAWS a line when on, so it is
  // green rather than red — on is the careful state here. The cell names the reviewer model,
  // because "on" alone hides which second opinion the project is paying for. Turning it off
  // is a human's act, which is exactly what this page is: no session can (fleet-guard.sh).
  { title: 'REVIEW GATE', onColor: C.green, toggle: p => toggleBoundary(p, 'review-gate'),
    blurb: `${C.dim}review gate: ${C.reset}${C.bold}on${C.reset}${C.dim} = no PR merges until a reviewer subagent's code review passed at its head (fleet-review status <pr>) · ${C.reset}${C.bold}off${C.reset}${C.dim} = merge as before (default). Reviewer, level and caps: fleet-project set <p> review-model|review-level|review-stalled|review-rounds${C.reset}`,
    state: p => {
      const on = boundaryOn(p, 'review-gate');
      let m = 'sonnet';
      try { const v = fs.readFileSync(path.join(profileDir(p.profile), 'fleet', `${sockOf(p)}.review-model`), 'utf8').trim(); if (/^(sonnet|opus|haiku|fable)$/.test(v)) m = v; } catch {}
      return { on, label: on ? `on · ${m}` : 'off' };
    } },
];
function projRules(proj) {
  try { return rulesCount(path.join(profileDir(proj.profile), 'fleet'), sockOf(proj)); } catch { return 0; }
}
// THE EDITOR GETS THE TERMINAL, then the screen takes it back. Raw mode off and the alternate
// screen left FIRST, written synchronously — tty is a stream, and a stream's write can still be
// queued when the editor draws. stdin is paused so nothing here reads the keys meant for the
// editor (libuv reads a tty through its own reopened descriptor, so the editor's is a plain
// blocking one). fleet-project opens the editor on /dev/tty itself; its stdout, the one-line
// summary, is not wanted on a screen about to be redrawn.
function editRules(proj) {
  try { process.stdin.pause(); process.stdin.setRawMode?.(false); } catch {}
  try { fs.writeSync(ttyFd, '\x1b[?1000l\x1b[?1006l\x1b[?25h\x1b[?1049l'); } catch {}
  for (const bin of [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-project'), 'fleet-project']) {
    const r = spawnSync(bin, ['rules', proj.name, 'edit'], { stdio: ['inherit', 'pipe', 'pipe'] });
    if (!r.error) break;
  }
  try { fs.writeSync(ttyFd, '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h'); } catch {}
  try { process.stdin.setRawMode?.(true); process.stdin.resume(); } catch {}
}
function boundaryOn(proj, b) {
  try { return fs.existsSync(path.join(profileDir(proj.profile), 'fleet', `${sockOf(proj)}.${b}`)); } catch { return false; }
}
const MODEL_RING = ['', 'opus', 'sonnet', 'haiku'];
function projModel(proj) {
  try {
    const v = fs.readFileSync(path.join(profileDir(proj.profile), 'fleet', `${sockOf(proj)}.model`), 'utf8').trim();
    // lib/model-kind.sh's model_name_valid, so the cell and a launch agree on what counts
    return (v !== 'default' && /^[A-Za-z0-9._:/@\[\]-]{1,100}$/.test(v)) ? v : '';
  } catch { return ''; }
}
// Written through fleet-project, like AGENT and the boundaries, so the file has one writer.
function cycleModel(proj) {
  const next = MODEL_RING[(Math.max(0, MODEL_RING.indexOf(projModel(proj))) + 1) % MODEL_RING.length];
  for (const bin of [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-project'), 'fleet-project']) {
    try { execFileSync(bin, ['set', proj.name, 'model', next || 'default'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return; }
    catch {}
  }
}
function toggleBoundary(proj, b) {
  const want = boundaryOn(proj, b) ? 'off' : 'on';
  for (const bin of [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-project'), 'fleet-project']) {
    try { execFileSync(bin, ['set', proj.name, b, want], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return; }
    catch {}
  }
}
// ── A SWITCH IN FLIGHT, OR ONE THAT DID NOT HAPPEN ─────────────────────────────
// Cycling AGENT moves the running master (lib/agent-switch.sh), but not always at once: it
// waits for the turn in progress, and a new agent that will not start is rolled back. Both
// are invisible from the cell, which shows the SETTING — so the row says which of them is
// going on, from the engine's own markers rather than a guess:
//   <sock>.master.switch         pending target       -> "switching to codex…"
//   <sock>.master.switch-failed  why the last one did not happen
// and, beside a pending switch to an agent that cannot resume, whether this master has a
// conversation on that agent it will NOT get back (codex's TUI does not flush on a pane kill).
function switchNote(proj) {
  const dir = path.join(profileDir(proj.profile), 'fleet'), k = path.join(dir, `${sockOf(proj)}.master`);
  const pend = pendingSwitchIn(dir, sockOf(proj), 'master');
  if (pend === 'rotate') return `${C.yellow}rotating master to a fresh conversation…${C.reset}`;
  if (pend) {
    let fresh = '';
    try {
      const convs = JSON.parse(fs.readFileSync(k + '.convs.json', 'utf8'));
      const pa = pend.split(' ')[0];         // "codex (<model>)" -> codex
      if (convs && convs[pa] && agentField(pa, 'resume') !== 'yes') fresh = ` · ${pa} can't resume — starts fresh`;
    } catch {}
    return `${C.yellow}switching to ${pend}…${fresh}${C.reset}`;
  }
  try { const f = fs.readFileSync(k + '.switch-failed', 'utf8').trim(); if (f) return `${C.red}${f}${C.reset}`; } catch {}
  // A ROTATION ON OFFER (lib/rotate.mjs): the master's conversation is past the project's line.
  // Said here as well as on the master's own band, because this is where the project's
  // rotate-at and rotate-auto are set, and the offer is what those two decide.
  try {
    const o = JSON.parse(fs.readFileSync(k + '.rotate-offer', 'utf8'));
    if (o && Array.isArray(o.why) && o.why.length) return `${C.yellow}rotation offered: ${o.why.join(' · ')} — fleet-rotate master${C.reset}`;
  } catch {}
  return '';
}
// One line naming only the agents that HAVE a caveat, so a fully-capable fourth agent
// adds nothing to it and the line stays readable at 80 columns.
function agentCaveats() {
  const bits = [];
  for (const a of installedAgents()) {
    if (a === 'claude') continue;
    for (const bin of [SIBLING_AGENT_BIN, 'fleet-agent']) {
      try {
        const c = execFileSync(bin, ['caveat', a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (c) bits.push(`${a}: ${c.split(':')[0]}`);
        break;
      } catch {}
    }
  }
  return bits.length ? bits.join(' · ') : '';
}
// FIRST RUN IS "THE LIST IS EMPTY", measured here and nowhere else. The projects file
// is the only thing that decides it, so a reader who removes their last project gets the
// guided screen back rather than the bare `+ add project` card they started from — which
// is right: at zero projects there is nothing to pick and nothing on screen says what to
// do about it. It is NOT a once-ever flag on disk; a flag would have to be kept in step
// with a file that can be edited by hand, and this cannot go stale.
let pFirstRun = false;
function pBuild() {
  const projs = visibleProjects();
  pFirstRun = projs.length === 0;
  pItems = [...projs.map(p => ({ project: p })), { add: true }];
  if (!pSelInit) {           // first build: land on the just-exited project, if any
    pSelInit = true;
    if (SELECT) { const i = pItems.findIndex(it => it.project && it.project.name === SELECT); if (i >= 0) pSel = i; }
  }
  pSel = Math.max(0, Math.min(pSel, pItems.length - 1));
}
// remove a project from the list (~/.config/ghostfleet/projects) — only the
// list entry; its tmux sessions and conversation history are left untouched.
function removeProject(name) {
  let lines;
  try { lines = fs.readFileSync(PROJECTS_CFG, 'utf8').split('\n'); } catch { return; }
  const kept = lines.filter(l => {
    const t = l.replace(/\r$/, '');
    if (!t.trim() || t.startsWith('#')) return true;   // keep comments + blanks
    return t.split('\t')[0] !== name;                  // drop only the matching project
  });
  try { fs.writeFileSync(PROJECTS_CFG, kept.join('\n')); } catch {}
}
// reorder: move a project `delta` positions in the list, persisted to the config
// (~/.config/ghostfleet/projects). Comment lines are kept (floated to the top);
// blank separators are dropped. Returns the project's new index, or -1.
function reorderProject(name, delta) {
  let lines;
  try { lines = fs.readFileSync(PROJECTS_CFG, 'utf8').split('\n'); } catch { return -1; }
  const isProj = l => { const t = l.replace(/\r$/, ''); return t.trim() && !t.startsWith('#'); };
  const projs = lines.filter(isProj);
  const comments = lines.filter(l => l.replace(/\r$/, '').trim().startsWith('#'));
  const idx = projs.findIndex(l => l.replace(/\r$/, '').split('\t')[0] === name);
  if (idx < 0) return -1;
  const ni = Math.max(0, Math.min(projs.length - 1, idx + delta));
  if (ni === idx) return idx;                     // already at the edge — nothing to do
  const [moved] = projs.splice(idx, 1);
  projs.splice(ni, 0, moved);
  try { fs.writeFileSync(PROJECTS_CFG, [...comments, ...projs].join('\n') + '\n'); } catch {}
  return ni;
}
// ── the first-run screen ────────────────────────────────────────────────────
// WHAT THIS REPLACES. An empty projects list drew the picker with exactly one card on it,
// `+ add project`, and nothing else: no statement of what a project IS here, no route to
// a session, and — the part that actually stalls people — no hint that `n` is what starts
// one once a project exists. Somebody who has just run ./install.sh arrives at precisely
// this screen, so it is the first thing the product ever shows and it explained none of
// itself.
//
// IT IS THE SAME SCREEN, NOT A NEW ONE. Same banner, same boxCard, same footer grammar as
// the picker it stands in for — the three steps are drawn as cards because cards are what
// this screen is made of, and a reader who has seen one screenshot of ghostfleet should
// not have to learn a second visual language to get past the first one.
//
// The demo line is last and deliberately quiet: somebody who wants to look before they
// register a real folder has a way through that does not touch anything of theirs, and
// somebody who came here to add their own repo does not have to read past it to do that.
// IS THE PHONE ALREADY SET UP? Read once and remembered, not per frame: this screen
// redraws on a 2.5s timer, and a file read per redraw to decide whether to print one line
// is a cost with no reader. The question only changes when somebody runs `fleet-serve
// enroll`, which is not something that happens while they are looking at this screen.
//   ENROLMENT is the signal, not the config file: a config with no passkey is somebody who
// ran `init` and stopped, which is the state this line most needs to reach. Guarded at
// every step — a hand-edited or half-written serve.json must leave this saying "not set up"
// rather than taking the screen down with it (CLAUDE.md: a ReferenceError here kills the
// whole pane).
// THE SAME EDITOR fleet-tab will run: $CLAUDE_FLEET_EDITOR, then $EDITOR, then nvim, first
// word only (an EDITOR of `code -w` is `code`). Memoised like phoneReady — a PATH walk per
// 2.5s redraw buys nothing.
function editorName() { return (process.env.CLAUDE_FLEET_EDITOR || process.env.EDITOR || 'nvim').trim().split(/\s+/)[0]; }
let _editorFound = null;
function editorFound() {
  if (_editorFound !== null) return _editorFound;
  const ed = editorName();
  const dirs = ed.includes('/') ? [''] : (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  _editorFound = dirs.some(d => { try { fs.accessSync(d ? path.join(d, ed) : ed, fs.constants.X_OK); return true; } catch { return false; } });
  return _editorFound;
}
let _phoneReady = null;
function phoneReady() {
  if (_phoneReady !== null) return _phoneReady;
  _phoneReady = false;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(HOME, '.config', 'ghostfleet', 'serve.json'), 'utf8'));
    _phoneReady = (c.clients || []).some(x => x && !x.revoked && (x.creds || []).length);
  } catch {}
  return _phoneReady;
}
function pRenderFirstRun() {
  const profTag = (PROFILE && PROFILE !== 'work') ? ` ${C.yellow}${PROFILE}${C.reset}` : '';
  const title = ` ${C.bold}ghostfleet${C.reset}${profTag} ${C.dim}— first run${C.reset}`;
  const intro = askLines(` ${C.bold}No projects yet.${C.reset} ${C.dim}A project is a folder this watches — a git repo, or one folder holding several checkouts of it.${C.reset}`);
  const steps = [
    boxCard('1 · pick a folder', ['your repo, or the', 'folder its checkouts', 'live in'], C.green, true),
    boxCard('2 · name it', ['what the fleet calls', 'it — defaults to the', "folder's own name"], C.cyan, false),
    boxCard('3 · press n', ['starts your first', 'session in that', 'checkout'], C.grey, false),
  ];
  const boxes = [];
  if (W() >= CW + 3) for (let i = 0; i < steps.length; i += cols())
    for (let li = 0; li < 5; li++) boxes.push(cardRowLine(steps.slice(i, i + cols()), li));
  const armed = pQuitArmed && Date.now() - pQuitArmed < QUIT_WINDOW;
  const quit = armed ? `${C.yellow}${C.bold}press ⌃C again to quit${C.reset}${C.dim}` : '⌃C ⌃C quit';
  const keys = keyHelp([[0, '⏎ start'], [2, 'c clone a repo instead'], [1, quit]], W() - 1);
  const tips = [
    // ^N opens the editor on a session's folder, and without one it fails from inside tmux
    // with nothing but `returned 1` — on a first install, where nobody knows ^N is ours.
    // Said here once, before it is pressed, rather than after.
    ...(editorFound() ? [] : askLines(` ${C.yellow}No editor for ^N:${C.reset}${C.dim} '${editorName()}' is not installed — re-run the installer to add Neovim, or set CLAUDE_FLEET_EDITOR.${C.reset}`)),
    ...askLines(` ${C.dim}Just looking? ${C.reset}ghostfleet demo${C.dim} builds three throwaway projects to explore — it touches nothing of yours.${C.reset}`),
    // ONLY WHEN IT IS USEFUL. Somebody who enrolled a phone months ago does not need to be
    // told this every time they empty their projects list, and a first-run screen that
    // lectures is one people learn to read past. Same rule as the demo line above it: it is
    // an offer, not an instruction, so it sits under the steps rather than becoming one.
    ...(phoneReady() ? [] : askLines(` ${C.dim}On your phone too? ${C.reset}fleet-phone${C.dim} — serve it over your tailnet, install it, answer a prompt from your pocket.${C.reset}`)),
  ];
  // The fullest of these the height holds: the ship goes first, then the tips and the gaps, then the
  // boxes, and the title and the keys stay.
  const f = (ls) => ls.map(fitLine), gap = EL, full = [gap, ...f(intro), gap, ...boxes, gap, ...f([keys]), gap, ...f(tips)];
  const frames = [
    ...(bannerFits() ? [[...f(banner([`${C.bold}ghostfleet${C.reset}${profTag}`, `${C.dim}— first run${C.reset}`])), ...full]] : []),
    [...f([title]), ...full],
    [...f([title, ...intro]), ...boxes, ...f([keys])],
    f([title, ...intro, keys]),
    f([title, keys]),
  ];
  drawFrame(frames.find(x => x.length <= H()) || frames[frames.length - 1]);
}
function pRender() {
  if (pSettings) return pRenderSettings();
  if (pSchedFor) return pRenderSchedule();
  if (pFirstRun && !pConfirmRemove) return pRenderFirstRun();
  const profTag = (PROFILE && PROFILE !== 'work') ? ` ${C.yellow}${PROFILE}${C.reset}` : '';
  const msg = pConfirmRemove
    ? askLines(`${C.red}${C.bold} remove '${pConfirmRemove}' from projects?${C.reset}${C.red} y = yes · any other key = cancel${C.reset}`)
    : [pSrchQ != null ? searchLineOf(pSrchQ, pSrchTyping, pSrchMatches(), pSel, 'project') : jumpStage ? jumpHint() : ''];
  const hits = new Set(pSrchMatches());
  // Asked only of the cards on the screen: each one reads every session its project has.
  const card = (i) => {
      const it = pItems[i], sel = i === pSel;
      if (it.add) return boxCard('+ add project', ['choose a root', 'folder…', 'c clone a repo'], C.yellow, sel);
      const st = projectStatus(it.project);
      let line, color;
      if (st.need > 0) { line = `● ${st.need} need you`; color = C.red; }
      else if (st.working > 0) { line = `◆ ${st.working} working`; color = C.cyan; }
      else if (st.parked > 0 && st.parked === st.total) { line = `⏸ ${st.parked} parked`; color = C.grey; }
      else if (st.total > 0) { line = `${st.total} session${st.total > 1 ? 's' : ''} · ready`; color = C.green; }
      else { line = 'no sessions yet'; color = C.grey; }
      // a message scheduled to this project's master shows as @<time> on the card
      const sm = readSched('master', path.join(profileDir(it.project.profile), 'fleet'), sockOf(it.project));
      if (schedPending(sm)) line += `  @${clockLabel(sm.at)}`;
      // Show the project's default agent beside its profile, but only when it HAS one
      // — the overwhelming case is claude, and printing it on every card would be noise
      // that hides the single project which actually differs.
      //
      // AND SHOW WHAT IS RUNNING WHEN THAT IS NOT THE DEFAULT. The 4th column is the
      // project's default and a session receives it AT BIRTH: the control plane passes
      // CLAUDE_FLEET_AGENT on new-session, so setting the column later cannot reach a
      // master that already exists. MEASURED: a project set to codex advertised codex on
      // this card for nineteen minutes while its master — created before the column was
      // written — ran claude, and nothing anywhere said so. Setting an agent on an
      // existing project is the ordinary way to arrive here, not an edge case.
      //   `running→default` rather than a colour, because the fix is to restart the
      //   session and an arrow says which direction that goes. Plain text on purpose:
      //   this string is clipped to the card width, and an escape inside it would be
      //   counted as visible columns.
      //   Same rule this file applies to a busy detector that cannot fire: never render
      //   a configured value as though it were an observed one.
      const pdir = path.join(profileDir(it.project.profile), 'fleet');
      const want = it.project.agent || 'claude';
      const live = st.total > 0 ? (agentOfIn(pdir, sockOf(it.project), 'master') || 'claude') : '';
      // A SWITCH THAT IS WAITING says so instead of the arrow: the arrow means "restart it to
      // apply", and since lib/agent-switch.sh nothing needs restarting — it is on its way.
      const pend = live ? pendingSwitchIn(pdir, sockOf(it.project), 'master') : '';
      const who = pend
        ? `${it.project.profile} · switching to ${pend}…`
        : (live && live !== want)
        ? `${it.project.profile} · ${live}→${want}`
        : (it.project.agent ? `${it.project.profile} · ${it.project.agent}` : it.project.profile);
      const num = i < 9 ? `${i + 1} ` : '';
      const shown = it.project.path.replace(HOME, '~'), folder = path.basename(it.project.path);
      // The folder is marked only where it says something the title does not.
      const hl = pSrchQ == null ? null : {
        q: pSrchQ, hit: hits.has(i),
        title: [num.length, num.length + it.project.name.length],
        row1: folder !== it.project.name && shown.endsWith(folder) ? [shown.length - folder.length, shown.length] : null,
      };
      return boxCard(`${num}${it.project.name}`, [who, shown, line], color, sel, hl);
  };
  const armed = pQuitArmed && Date.now() - pQuitArmed < QUIT_WINDOW;
  const quit = armed
    ? `${C.yellow}${C.bold}press ⌃C again to quit${C.reset}${C.dim}`
    : '⌃C ⌃C quit';
  pTop = drawCards({
    line: ` ${C.bold}ghostfleet${C.reset}${profTag} ${C.dim}— projects${C.reset}`,
    beside: [`${C.bold}ghostfleet${C.reset}${profTag}`, `${C.dim}— projects${C.reset}`],
    msg, count: pItems.length, sel: pSel, top: pTop, card, at: 3,
    keys: [[8, '↑↓←→/hjkl move'], [2, '/ find'], [9, '⇧hjkl reorder'], [1, '⏎/1-9 open'], [6, 'Ctrl-f jump'],
           [4, 'Ctrl-s sessions'], [7, 's schedule'], [3, ', settings'], [5, 'x remove'], [0, quit]],
  });
}
// settings page: per-project toggle for the worker→master auto-nudge (notify-lead)
//
// THE FRAME IS NEVER TALLER THAN THE TERMINAL, whatever the page lists. It was written top to
// bottom and let the terminal deal with the rest, so every line wider than the pane wrapped and
// cost a row nobody counted. With six experimental rows at 120x24 it came out taller than the
// pane: the title and the column names scrolled off, and the page started mid-blurb. Cutting the
// descriptions alone would pass until the list outgrew the rows, and a window alone would still
// miscount any line that wrapped, so it takes both:
//   - every line is cut to the width, so a line costs exactly one row;
//   - the list is windowed in lines around the cursor, between a head and a footer that stay;
//   - the setting columns are windowed as well, or a cut would hide the very cell the cursor is on
//     (seven columns need 163 cells, so this is 120 columns as much as 80);
//   - the slot under the title carries the whole text of whatever the cursor is on, so what a row
//     loses to the cut is one key away, in the place this page already explains its selection.
function pRenderSettings() {
  const projs = visibleProjects();
  const nRows = projs.length + X.FEATURES.length;
  pSetSel = Math.max(0, Math.min(pSetSel, nRows - 1));
  const onExp = pSetSel >= projs.length;
  const feat = onExp ? X.FEATURES[pSetSel - projs.length] : null;
  // One cell short of the edge: a line that fills the last column leaves the cursor waiting to
  // wrap, and what the erase after it does from there depends on the terminal.
  const width = W() - 1, rows = H();
  // The column that held nothing but space goes first when the width is short.
  const gutter = ' '.repeat(width >= 112 ? 6 : 0);
  const left = 3 + gutter.length + 2 + 22 + 1 + 10;
  const nCols = Math.min(SETCOLS.length, Math.max(1, Math.floor((width - left - 4) / 17)));
  const firstCol = Math.max(0, Math.min(pSetCol - nCols + 1, SETCOLS.length - nCols));
  const shownCols = SETCOLS.slice(firstCol, firstCol + nCols);
  const colsLeft = SETCOLS.length - firstCol - nCols;

  // ── the list ──
  const body = [];
  let selLine = 0;
  if (!projs.length) body.push(` ${C.dim}(no projects yet)${C.reset}`);
  projs.forEach((p, i) => {
    const sel = i === pSetSel;
    const cur = sel ? `${C.bold}${C.white}▸ ` : '   ';
    const name = (sel ? C.bold + C.white : C.reset) + padEndV(p.name, 22) + C.reset;
    const cells = shownCols.map((c, k) => {
      const st = c.state(p);
      const lit = sel && firstCol + k === pSetCol;             // the cell space/⏎ acts on
      const txt = padEndV((st.on ? '● ' : '○ ') + st.label, 16);
      return (lit ? C.rev : '') + (st.on ? c.onColor : C.grey) + txt + C.reset;
    });
    if (sel) selLine = body.length;
    body.push(`${cur}${gutter}  ${name} ${C.dim}${padEndV(p.profile, 10)}${C.reset}${cells.join(' ')}`);
    // On a line of its own: at the row's end it says WHEN a switch lands, and the cut would take it.
    const note = switchNote(p);
    if (note) body.push(`${' '.repeat(3 + gutter.length + 2)}${note}`);
  });
  // THE EXPERIMENTAL SECTION: global, one row per feature, each tagged every time it is
  // drawn. Its rows continue the project rows, so ↓ walks into them and space/⏎ flips one.
  body.push('', ` ${C.bold}Experimental${C.reset} ${C.dim}— every project, off on a new install, and off means gone, not hidden${C.reset}`);
  X.FEATURES.forEach((f, k) => {
    const sel = projs.length + k === pSetSel;
    let on = false; try { on = X.enabled(f.name); } catch {}
    const cur = sel ? `${C.bold}${C.white}▸ ` : '   ';
    const st = (sel ? C.rev : '') + (on ? C.green : C.grey) + padEndV((on ? '● on' : '○ off'), 8) + C.reset;
    if (sel) selLine = body.length;
    body.push(`${cur}${gutter}  ${(sel ? C.bold + C.white : C.reset) + padEndV(f.name, 22) + C.reset} ${st} ${C.yellow}[${X.TAG}]${C.reset} `
         + `${C.dim}${sel && pSetMsg ? pSetMsg : f.what}${C.reset}`);
  });

  // ── what stays ──
  const title = ` ${C.bold}settings${C.reset} ${C.dim}— per project${C.reset}`;
  const wrapped = (t) => wrapSgr(t, width - 1);
  const desc = wrapped(feat ? `${C.dim}${pSetMsg || feat.what}${C.reset}` : SETCOLS[pSetCol].blurb);
  // As tall as the tallest text it can hold, so walking the list does not move the rows under the
  // cursor every time a longer description comes up.
  const slot = Math.max(desc.length, ...[...SETCOLS.map(c => c.blurb), ...X.FEATURES.map(f => f.what)].map(t => wrapped(t).length));
  const glob = fs.existsSync(GLOBAL_NOTIFY());
  const nudge = ` ${C.dim}nudge global default: ${C.reset}${glob ? `${C.green}on` : `${C.grey}off`}${C.reset}`;
  const colHead = `${C.dim}${padEndV(firstCol ? `← ${firstCol}` : '', 3 + gutter.length)}  ${padEndV('PROJECT', 22)} ${padEndV('PROFILE', 10)}${shownCols.map((c, k) => (firstCol + k === pSetCol ? C.bold + C.white : C.dim) + padEndV(c.title, 16) + C.reset).join(' ')}${C.reset}${colsLeft ? ` ${C.dim}→ ${colsLeft}${C.reset}` : ''}`;
  // Named per row and column, so the key's own description changes with what it will do.
  const verb = feat ? `turn ${feat.name} on/off` : (SETCOLS[pSetCol].verb || 'toggle');
  const keys = [
    ` ↑↓/jk row · ←→/hl column · space/⏎ ${verb} · esc/\` back`,
    ` ↑↓ row · ←→ column · space ${verb} · esc back`,
    ' ↑↓ · ←→ · space · esc back',
  ].find(f => vis(f) <= width) || ' esc back';
  // What gives way when the height is short: the spacers and the global default, then the
  // description's later lines. Never the title, the row under the cursor or the keys.
  const roomy = rows >= 1 + slot + 3 + 3 + 2;
  const descRows = roomy ? slot : Math.max(rows >= 5 ? 1 : 0, Math.min(desc.length, rows - 6));
  const descLines = Array.from({ length: descRows }, (_, i) => (desc[i] === undefined ? '' : ` ${desc[i]}`));
  // A text this pane cannot hold says so; `fleet-experimental list` still has all of a feature's.
  if (desc.length > descRows && descRows) descLines[descRows - 1] += '…';
  const head = [title, ...descLines, ...(roomy ? [nudge, ''] : []), ...(rows >= 4 ? [colHead] : [])];
  const foot = [...(roomy ? [''] : []), `${C.dim}${keys}${C.reset}`];
  const frame = [...head, ...windowLines(body, selLine, Math.max(1, rows - head.length - foot.length)), ...foot];
  // The last line ends without a newline: on the bottom row, one scrolls the whole frame up.
  out(`\x1b[H${frame.slice(0, rows).map(l => clipSgr(l, width) + '\x1b[K').join('\n')}\x1b[J`);
}
// schedule a message to a project's master (mirrors the grid's renderSchedule)
function pRenderSchedule() {
  const { proj, dir, sock } = pSchedFor;
  let buf = '\x1b[H';
  buf += ` ${C.bold}schedule a message${C.reset} ${C.dim}→ ${proj.name} · master${C.reset}\x1b[K\n`;
  const existing = readSched('master', dir, sock);
  if (schedPending(existing))
    buf += ` ${C.yellow}currently: @${clockLabel(existing.at)} "${existing.msg}"${existing.held ? ' (waits for an answer)' : ''}${C.reset} ${C.dim}— a new time replaces it; empty + ⏎ cancels${C.reset}\x1b[K\n`;
  else
    buf += '\x1b[K\n';
  const parts = pSchedInput.split('|');
  const at = parseWhen((parts[0] || '').trim());
  const msg = (parts[1] || 'continue').trim() || 'continue';
  buf += ` send at:  ${C.bold}${pSchedInput}${C.reset}▏\x1b[K\n`;
  buf += at
    ? ` ${C.green}→ ${clockLabel(at)}  (${new Date(at * 1000).toLocaleString()})${C.reset}\x1b[K\n`
    : ` ${C.dim}→ enter a time${C.reset}\x1b[K\n`;
  buf += ` ${C.dim}message:${C.reset} ${msg}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} examples: 3:50am · 15:30 · +2h   ·   customize text with  <time> | <message>${C.reset}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} ⏎ schedule · empty + ⏎ clears a pending one · esc/\` back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function pMove(d) { const nc = drawn.nc; let n = pSel; if (d === 'left') n--; else if (d === 'right') n++; else if (d === 'up') n -= nc; else if (d === 'down') n += nc; if (n >= 0 && n < pItems.length) pSel = n; }
function onKeyProjects(key) {
  const mev = parseMouse(key);
  if (mev) {
    // On the first-run screen the three boxes are STEPS, not projects, so a click there
    // has no project index to resolve to. Any click there means the
    // one thing the screen offers.
    if (mev.press && mev.button === 0 && pFirstRun && !pSettings && !pSchedFor && !pConfirmRemove) return finish('firstproject');
    if (mev.press && mev.button === 0 && !pConfirmRemove && !pSchedFor && !pSettings) {
      const idx = drawn.at(mev.x, mev.y);
      if (idx >= 0 && idx < pItems.length) {
        pSel = idx;
        const it = pItems[pSel];
        if (it?.add) return finish('addproject');
        if (it?.project) return finish(`project${US}${it.project.name}`);
      }
    }
    return;
  }
  if (pSettings) {                                   // per-project toggles (rows × columns)
    const projs = visibleProjects();
    if (key === '\x1b' || key === '\x03' || key === '\x60') { pSettings = false; }
    else if (key === '\x1b[A' || key === 'k') { pSetSel = Math.max(0, pSetSel - 1); pSetMsg = ''; }
    else if (key === '\x1b[B' || key === 'j') { pSetSel = Math.min(projs.length + X.FEATURES.length - 1, pSetSel + 1); pSetMsg = ''; }
    else if (key === '\x1b[D' || key === 'h') pSetCol = Math.max(0, pSetCol - 1);
    else if (key === '\x1b[C' || key === 'l') pSetCol = Math.min(SETCOLS.length - 1, pSetCol + 1);
    else if (key === ' ' || key === '\r' || key === '\n') {
      if (pSetSel >= projs.length) { const f = X.FEATURES[pSetSel - projs.length]; if (f) toggleExperimental(f.name); }
      else { const p = projs[pSetSel]; if (p) SETCOLS[pSetCol].toggle(p); }
    }
    pRender(); return;
  }
  if (pSchedFor) {                                   // typing a scheduled message to a master
    if (key === '\x1b' || key === '\x03' || key === '\x60') { pSchedFor = null; pSchedInput = ''; }
    else if (key === '\r' || key === '\n') {
      const { proj, sock, dir } = pSchedFor;
      const parts = pSchedInput.split('|');
      const whenStr = (parts[0] || '').trim();
      if (whenStr === '') { cancelSchedule('master', dir, sock); pSchedFor = null; pSchedInput = ''; }   // clear pending
      else {
        const msg = (parts[1] || 'continue').trim() || 'continue';
        const env = { CLAUDE_CONFIG_DIR: profileDir(proj.profile), CLAUDE_FLEET_DIR: dir };
        if (schedule('master', whenStr, msg, sock, dir, env)) { pSchedFor = null; pSchedInput = ''; }
        // invalid time -> stay in schedule mode so they can fix it
      }
    } else if (key === '\x7f' || key === '\b') { pSchedInput = pSchedInput.slice(0, -1); }
    else if (key.length === 1 && key >= ' ') { pSchedInput += key; }
    pRender(); return;
  }
  if (pConfirmRemove) {
    if (key === 'y' || key === 'Y') { removeProject(pConfirmRemove); pConfirmRemove = null; pBuild(); }
    else pConfirmRemove = null;
    pRender(); return;
  }
  // The search comes BEFORE the chord and the quit, as on the grid: while `/` is up every
  // key is the search's, and ⌃C clears it rather than arming a quit.
  if (pSrchQ != null) { pQuitArmed = 0; const c = pSearchKey(key); if (c) return finish(c); pRender(); return; }
  // Fully exiting to the shell (this is the ONLY screen whose quit does that)
  // now takes ⌃C twice, so a single stray key can't drop the whole fleet UI.
  // First ⌃C arms + shows a hint; a second within QUIT_WINDOW quits.
  {                                                  // C-f jump chord (see jumpKey)
    const j = jumpKey(key);
    if (j) { if (j !== 'handled') return finish(j); pRender(); return; }
  }
  if (key === '\x03') {
    if (pQuitArmed && Date.now() - pQuitArmed < QUIT_WINDOW) return finish('');
    pQuitArmed = Date.now(); pRender(); return;
  }
  if (pQuitArmed) pQuitArmed = 0;                    // any other key disarms a pending quit
  // FIRST RUN HAS ONE ACTION, so it consumes every other key rather than falling through.
  // The picker's keys below all act on `pItems[pSel]` — a project — and there is no
  // project; `x`, `s`, ⇧hjkl and the digits would each find `undefined` and do nothing,
  // which from the reader's side is a screen that ignores the keyboard. Placed AFTER the
  // ⌃C handling above on purpose: quitting must work from here too.
  if (pFirstRun) {
    if (key === '\r' || key === '\n' || key === ' ') return finish('firstproject');
    if (key === 'c' || key === 'C') return finish('firstclone');
    pRender(); return;
  }
  if (key === '\x1b[A' || key === 'k') pMove('up');
  else if (key === '\x1b[B' || key === 'j') pMove('down');
  else if (key === '\x1b[C' || key === 'l') pMove('right');
  else if (key === '\x1b[D' || key === 'h') pMove('left');
  // ⇧+hjkl: reorder — move the selected project in the list (persisted).
  else if (key === 'H' || key === 'L' || key === 'K' || key === 'J') {
    const it = pItems[pSel];
    if (it?.project) {
      const nc = drawn.nc;
      const delta = key === 'H' ? -1 : key === 'L' ? 1 : key === 'K' ? -nc : nc;
      const ni = reorderProject(it.project.name, delta);
      pBuild(); if (ni >= 0) pSel = ni;
    }
  }
  else if (key === 'x') { const it = pItems[pSel]; if (it?.project) pConfirmRemove = it.project.name; }
  else if (key === 'c' || key === 'C') { if (pItems[pSel]?.add) return finish('clonerepo'); }
  else if (key === 's' || key === 'S') {
    const it = pItems[pSel];
    if (it?.project) { pSchedFor = { proj: it.project, sock: sockOf(it.project), dir: path.join(profileDir(it.project.profile), 'fleet') }; pSchedInput = ''; }
  }
  else if (key >= '1' && key <= '9') {                       // insta-jump: digit -> that project
    const it = pItems[Number(key) - 1];
    if (it?.project) { pSel = Number(key) - 1; return finish(`project${US}${it.project.name}`); }
  }
  else if (key === '\x13') {                                 // ^S -> straight to the sessions grid
    const it = pItems[pSel];
    if (it?.project) return finish(`sessions${US}${it.project.name}`);
  }
  // ^X -> the stack, from here too. The stack lists every project's sessions, so it
  // doesn't matter which card is selected — but it still has to be opened through a
  // project, because stack.tsv lives in that project's PROFILE dir.
  //   It was ^T until tabs took that key. This screen had its OWN copy of the binding,
  // which is how ^T went on opening the stack here long after the session grid and tmux
  // had both moved on — the same chord meaning two different things one screen apart.
  else if (key === '\x18') {
    const it = pItems[pSel] || pItems.find(x => x.project);
    if (it?.project) return finish(`stackfor${US}${it.project.name}`);
  }
  // ^T / ^N -> a terminal or the editor at the SELECTED PROJECT'S ROOT, without booting
  // its master first. Opened by the loop rather than here: this screen has no socket for
  // that project yet (it may never have been entered), and the server has to come up
  // with the fleet's tmux config or the tab would have none of the bindings.
  else if (key === '\x14' || key === '\x0e') {
    const it = pItems[pSel] || pItems.find(x => x.project);
    if (it?.project) return finish(`tabfor${US}${it.project.name}${US}${key === '\x14' ? 'term' : 'edit'}`);
  }
  else if (key === '/') { pSrchQ = ''; pSrchTyping = true; }
  else if (key === ',') { pSettings = true; pSetSel = 0; pSetMsg = ''; }   // open the settings page
  else if (key === '\r' || key === '\n') {
    const it = pItems[pSel];
    if (it?.add) return finish('addproject');
    if (it?.project) return finish(`project${US}${it.project.name}`);
  }
  pRender();
}

// add-project folder browser
let curDir = HOME, dirEntries = [], dSel = 0;
function dBuild() {
  let subs = [];
  try { subs = fs.readdirSync(curDir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort(); } catch {}
  dirEntries = ['..', ...subs];
  dSel = Math.max(0, Math.min(dSel, dirEntries.length - 1));
}
// CLONE FROM HERE. The browser only ever registered a folder that already existed, so a
// repo you had not cloned yet meant leaving ghostfleet for a shell, cloning, and coming
// back to find it — on a fresh machine, which is exactly when there is nothing to pick.
// `c` asks for a URL or owner/repo and clones it INTO the folder on screen, so choosing
// where it lands is the navigation you were already doing.
//   The clone itself is NOT run here. This screen is on the alternate buffer in raw mode,
// and git can ask for a username, a password or a host key: a prompt drawn under a TUI
// is a prompt nobody sees, and a clone that hangs on it looks like a frozen screen. The
// answer goes back to bin/ghostfleet, which runs git on the ordinary terminal.
let dCloning = false, dCloneInput = '', dMsg = '';
const CLONE_OK = /^(https?:\/\/|ssh:\/\/|git@|file:\/\/|\/|~)|^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
function dRenderClone() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}clone a repo${C.reset} ${C.dim}— it becomes the project${C.reset}\x1b[K\n`;
  buf += ` ${C.dim}into${C.reset} ${C.cyan}${curDir.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` repo:  ${C.bold}${dCloneInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += (dMsg ? ` ${C.red}${dMsg}${C.reset}` : '') + '\x1b[K\n';
  buf += ` ${C.dim}a URL (https://… or git@…), or ${C.reset}owner/repo${C.dim} for GitHub${C.reset}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} ⏎ clone it · esc back to the folders${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
// TYPE OR PASTE THE PATH. Measured on a first run from a fresh account: registering the
// first project took 7 keystrokes and 5 of them were arrowing down a home directory to a
// folder whose full path the reader could have typed in one go — and on a real home, with
// a few dozen entries, the arrowing is the whole of the interaction. `/` is the jump key
// everywhere else a list is scrollable, and it is the only printable key this screen had
// left: c clones, s selects, hjkl move.
//   IT NAVIGATES, IT DOES NOT SELECT. The keys that move you and the key that registers a
// project stay separate — ⏎ in a text box is also how a typo gets dismissed, and that is
// not a key that should be able to register the wrong folder. So this lands you there and
// `s` still does the selecting, one line below on the same hint bar.
let dTyping = false, dPathInput = '', dFSel = 0;
// TYPE TO FILTER, IN THE SAME BOX. A home directory with dozens of sibling checkouts is a
// long arrow down, and the path box only helped a reader who already knew the whole path.
// So what is typed here is BOTH: while it has no `/` and no leading `~` it is part of a
// name, and the folders on screen narrow to the ones containing it (case-insensitive) with
// ↑↓ to pick among them; the moment it reads as a path, it is the path box it always was.
// Every letter on the listing screen is already a command (hjkl move, s select, c clone,
// n new), so the filter lives behind `/`, which is where anyone who wants to type goes.
//   ⏎ on an EXACT name goes there, as the relative path always did — so `toolbox` lands in
// toolbox even when `toolbox-old` sorts first among the matches.
const dIsPath = (v) => v.includes('/') || v.startsWith('~');
function dMatches() {
  const q = dPathInput.trim().toLowerCase();
  const subs = dirEntries.filter(e => e !== '..');
  return q && !dIsPath(q) ? subs.filter(e => e.toLowerCase().includes(q)) : subs;
}
function dRenderPath() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}go to a folder${C.reset} ${C.dim}— type or paste its path, or part of a name to filter${C.reset}\x1b[K\n`;
  buf += ` ${C.dim}from${C.reset} ${C.cyan}${curDir.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` path:  ${C.bold}${dPathInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += (dMsg ? ` ${C.red}${dMsg}${C.reset}` : '') + '\x1b[K\n';
  if (dIsPath(dPathInput.trim())) {
    buf += ` ${C.dim}absolute, ${C.reset}~/…${C.dim}, or relative to the folder above${C.reset}\x1b[K\n\x1b[K\n`;
    buf += `${C.dim} ⏎ go there (then ${C.reset}s${C.dim} to pick it) · esc back to the folders${C.reset}\x1b[K\n\x1b[J`;
    return out(buf);
  }
  const all = dirEntries.filter(e => e !== '..').length, ms = dMatches();
  dFSel = Math.max(0, Math.min(dFSel, ms.length - 1));
  buf += ` ${C.dim}${ms.length} of ${all} folder${all === 1 ? '' : 's'}${C.reset}\x1b[K\n`;
  const maxShow = Math.max(4, (process.stderr.rows || 24) - 12);
  let start = Math.max(0, dFSel - Math.floor(maxShow / 2));
  const end = Math.min(ms.length, start + maxShow);
  start = Math.max(0, end - maxShow);
  if (!ms.length) buf += `  ${C.dim}no folder here matches '${dPathInput.trim()}'${C.reset}\x1b[K\n`;
  for (let i = start; i < end; i++) {
    const sel = i === dFSel;
    buf += `${sel ? `${C.bold}${C.green}▸ ` : '  '}${ms[i]}/${sel ? C.reset : ''}\x1b[K\n`;
  }
  buf += `\x1b[K\n${C.dim} ↑↓ pick · ⏎ open it (then ${C.reset}s${C.dim} to pick it) · a / or ~ makes it a path · esc back${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function dRender() {
  if (dCloning) return dRenderClone();
  if (dTyping) return dRenderPath();
  if (dNewing) return dRenderNew();
  let buf = '\x1b[H';
  buf += ` ${C.bold}add project${C.reset} ${C.dim}— pick a root folder (holds your checkouts/worktrees)${C.reset}\x1b[K\n`;
  buf += ` ${C.cyan}${curDir.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  const maxShow = Math.max(6, (process.stderr.rows || 24) - 9);
  let start = Math.max(0, dSel - Math.floor(maxShow / 2));
  const end = Math.min(dirEntries.length, start + maxShow);
  start = Math.max(0, end - maxShow);
  for (let i = start; i < end; i++) {
    const e = dirEntries[i], sel = i === dSel;
    buf += `${sel ? `${C.bold}${C.green}▸ ` : '  '}${e === '..' ? '../' : e + '/'}${sel ? C.reset : ''}\x1b[K\n`;
  }
  buf += (dMsg ? ` ${C.green}${dMsg}${C.reset}` : '') + '\x1b[K\n';
  buf += `${C.dim} ↑↓ move · ⏎/→ open · ← up · / type a path or filter · s select THIS folder · n new folder · c clone here · esc cancel${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function onKeyClone(key) {
  if (key === '\x03') return finish('');
  if (key === '\x1b' || key === '\x60') { dCloning = false; dMsg = ''; return dRender(); }
  if (key === '\r' || key === '\n') {
    const v = dCloneInput.trim();
    if (!v) { dMsg = 'type a URL or owner/repo'; return dRender(); }
    if (!CLONE_OK.test(v)) { dMsg = `'${v}' is not a URL or owner/repo`; return dRender(); }
    return finish(`clone${US}${v}${US}${curDir}`);
  }
  if (key === '\x7f' || key === '\b') { dCloneInput = dCloneInput.slice(0, -1); dMsg = ''; }
  else {
    // A URL is the thing people paste, and a paste is one multi-character read — the
    // same reason onKeyName filters instead of testing key.length.
    const t = (!key || key.startsWith('\x1b')) ? '' : [...key].filter(ch => ch > ' ' && ch !== '\x7f').join('');
    if (t) { dCloneInput += t; dMsg = ''; }
  }
  dRender();
}
function onKeyPath(key) {
  if (key === '\x03') return finish('');
  if (key === '\x1b' || key === '\x60') { dTyping = false; dMsg = ''; return dRender(); }
  if (key === '\r' || key === '\n') {
    const v = dPathInput.trim();
    if (!v) { dMsg = 'type a path, or esc to go back'; return dRender(); }
    if (!dIsPath(v)) {
      const ms = dMatches();
      const pick = ms.find(e => e.toLowerCase() === v.toLowerCase()) ?? ms[dFSel];
      if (pick) { dTyping = false; dMsg = ''; curDir = path.join(curDir, pick); dSel = 0; dBuild(); return dRender(); }
      // no match: `.` and `..` are still paths, and anything else gets the path box's answer
    }
    // ~ IS THE SHELL'S, NOT THE KERNEL'S. Nothing has expanded it by the time a keystroke
    // reaches here, so `~/code` would be looked up as a folder literally called `~`.
    const abs = path.resolve(curDir, v === '~' ? HOME : v.startsWith('~/') ? path.join(HOME, v.slice(2)) : v);
    let ok = false;
    try { ok = fs.statSync(abs).isDirectory(); } catch {}
    // WHICH OF THE TWO WAYS IT IS WRONG. "no such folder" and "that is a file" send the
    // reader to different places — one is a typo, the other is a path that is right about
    // the repo and one level too deep.
    if (!ok) { dMsg = fs.existsSync(abs) ? `${abs.replace(HOME, '~')} is a file, not a folder` : `no folder at ${abs.replace(HOME, '~')}`; return dRender(); }
    dTyping = false; dMsg = ''; curDir = abs; dSel = 0; dBuild(); return dRender();
  }
  if (key === '\x1b[A') { dFSel = Math.max(0, dFSel - 1); return dRender(); }
  if (key === '\x1b[B') { dFSel++; return dRender(); }
  if (key === '\x7f' || key === '\b') { dPathInput = dPathInput.slice(0, -1); dMsg = ''; dFSel = 0; }
  else {
    // SPACES ARE LEGAL IN A PATH, which is the one way this filter differs from the clone
    // box's: `ch > ' '` there drops the space, and a folder with one in its name could
    // then be typed but never reached. Escape sequences and DEL still go.
    const t = (!key || key.startsWith('\x1b')) ? '' : [...key].filter(ch => ch >= ' ' && ch !== '\x7f').join('');
    if (t) { dPathInput += t; dMsg = ''; dFSel = 0; }
  }
  dRender();
}

// N = NEW FOLDER HERE. A project whose root did not exist yet meant leaving for a shell to
// mkdir — and to git init, because a root with no git has nothing to branch worktrees
// from, so the first spawn in it fails for a reason the reader never chose. The name is
// ONE folder: a `/` would make parents nobody asked for, and an existing name is refused
// rather than "reused", since a folder that was already there is not the empty one the
// reader thinks they just made. git init is a question with Y as the default, because a
// fleet root is almost always a repo — and n is there for a container that will hold
// clones instead. Cursor lands on the new folder; ⏎ opens it and s picks it, as ever.
let dNewing = false, dNewInput = '', dInitFor = '';
function dRenderNew() {
  let buf = '\x1b[H';
  if (dInitFor) {
    buf += ` ${C.bold}made${C.reset} ${C.cyan}${path.join(curDir, dInitFor).replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
    buf += ` git init it? ${C.dim}a root with no git has nothing to branch worktrees from${C.reset}  ${C.bold}[Y/n]${C.reset}\x1b[K\n\x1b[K\n`;
    buf += (dMsg ? ` ${C.red}${dMsg}${C.reset}` : '') + '\x1b[K\n\x1b[J';
    return out(buf);
  }
  buf += ` ${C.bold}new folder${C.reset} ${C.dim}— made here, empty${C.reset}\x1b[K\n`;
  buf += ` ${C.dim}in${C.reset} ${C.cyan}${curDir.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` name:  ${C.bold}${dNewInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += (dMsg ? ` ${C.red}${dMsg}${C.reset}` : '') + '\x1b[K\n';
  buf += `${C.dim} ⏎ make it · esc back to the folders${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function dLandOn(name) {
  dNewing = false; dInitFor = ''; dBuild();
  const i = dirEntries.indexOf(name); if (i >= 0) dSel = i;
  dRender();
}
function onKeyNew(key) {
  if (key === '\x03') return finish('');
  if (dInitFor) {
    const name = dInitFor;
    if (key === '\r' || key === '\n' || key === 'y' || key === 'Y') {
      try { execFileSync('git', ['init', '-q'], { cwd: path.join(curDir, name), stdio: 'ignore' }); dMsg = `git init — ${name} is a repo`; }
      catch (e) { dMsg = `made ${name}, but git init failed: ${String(e.message || e).split('\n')[0]}`; }
      return dLandOn(name);
    }
    if (key === 'n' || key === 'N' || key === '\x1b' || key === '\x60') { dMsg = `made ${name} (no git)`; return dLandOn(name); }
    return;
  }
  if (key === '\x1b' || key === '\x60') { dNewing = false; dMsg = ''; return dRender(); }
  if (key === '\r' || key === '\n') {
    const v = dNewInput.trim();
    if (!v) { dMsg = 'type a name, or esc to go back'; return dRender(); }
    if (v.includes('/')) { dMsg = `a name is one folder — no '/' (go there first, then n)`; return dRender(); }
    if (v === '.' || v === '..') { dMsg = `'${v}' is not a name`; return dRender(); }
    if (fs.existsSync(path.join(curDir, v))) { dMsg = `${v} already exists here`; return dRender(); }
    try { fs.mkdirSync(path.join(curDir, v)); }
    catch (e) { dMsg = `could not make ${v}: ${e.code || e.message}`; return dRender(); }
    dInitFor = v; dMsg = ''; return dRender();
  }
  if (key === '\x7f' || key === '\b') { dNewInput = dNewInput.slice(0, -1); dMsg = ''; }
  else {
    // the path box's filter: spaces are legal in a name, escape sequences and DEL are not
    const t = (!key || key.startsWith('\x1b')) ? '' : [...key].filter(ch => ch >= ' ' && ch !== '\x7f').join('');
    if (t) { dNewInput += t; dMsg = ''; }
  }
  dRender();
}
function onKeyAdd(key) {
  if (dCloning) return onKeyClone(key);
  if (dTyping) return onKeyPath(key);
  if (dNewing) return onKeyNew(key);
  if (key === '/') { dTyping = true; dPathInput = ''; dFSel = 0; dMsg = ''; return dRender(); }
  if (key === 'n' || key === 'N') { dNewing = true; dNewInput = ''; dInitFor = ''; dMsg = ''; return dRender(); }
  if (key === 'c' || key === 'C') { dCloning = true; dCloneInput = ''; dMsg = ''; return dRender(); }
  if (key === '\x1b' || key === '\x03' || key === '\x60') return finish('');
  if (key === '\x1b[A' || key === 'k') dSel = Math.max(0, dSel - 1);
  else if (key === '\x1b[B' || key === 'j') dSel = Math.min(dirEntries.length - 1, dSel + 1);
  else if (key === '\x1b[D' || key === 'h') { curDir = path.dirname(curDir); dSel = 0; dBuild(); }
  else if (key === '\x1b[C' || key === 'l' || key === '\r' || key === '\n') {
    const e = dirEntries[dSel];
    curDir = e === '..' ? path.dirname(curDir) : path.join(curDir, e);
    dSel = 0; dBuild();
  } else if (key === 's' || key === 'S') return finish(`newproject${US}${curDir}`);
  dRender();
}

// ── name-the-project (first run only) ───────────────────────────────────────
// Step 2 of the guided path, and it exists because the name is not cosmetic: it is the
// project's identity everywhere — the card, `ghostfleet <name>`, and the tmux fleet
// socket `cf-<name>` that every status read is scoped by. The folder browser derives it
// from the basename, which is usually right and is silently wrong for a checkout called
// `src`, `repo`, or `main`.
//
// SAME CHARSET AS fleet-project, and refused HERE rather than there. The add is run by
// bin/fleet-project (one writer for this file, see bin/ghostfleet), which exits non-zero
// on a bad name — but that happens after this screen has closed, so the refusal would
// arrive as a flash on a screen the reader has already left. The rule is duplicated on
// purpose and the two are pinned together by the suite.
//
// Deliberately NOT wired into `+ add project`: that path is unchanged for people who
// already have projects, and a naming step appearing in a flow they know is a regression
// dressed as a feature.
// pn* and not name*: `pnInput` is already the NEW-SESSION naming box further up this
// file (mode 'nameprompt'). Every screen here shares one module scope, so a second `let
// pnInput` is a SyntaxError that takes the whole grid pane down — the file is one
// program, not one screen.
let pnInput = '', pnPath = '', pnMsg = '';
const NAME_OK = /^[A-Za-z0-9._-]+$/;
function nRender() {
  let buf = '\x1b[H';
  buf += ` ${C.bold}name this project${C.reset} ${C.dim}— step 2 of 3${C.reset}\x1b[K\n`;
  buf += ` ${C.cyan}${pnPath.replace(HOME, '~')}${C.reset}\x1b[K\n\x1b[K\n`;
  buf += ` name:  ${C.bold}${pnInput}${C.reset}▏\x1b[K\n\x1b[K\n`;
  buf += (pnMsg ? ` ${C.red}${pnMsg}${C.reset}` : '') + '\x1b[K\n';
  buf += ` ${C.dim}letters, digits, . _ - — it names the card, ${C.reset}ghostfleet ${pnInput || '<name>'}${C.dim}, and the fleet socket${C.reset}\x1b[K\n\x1b[K\n`;
  buf += `${C.dim} ⏎ add it · esc/\` cancel${C.reset}\x1b[K\n\x1b[J`;
  out(buf);
}
function onKeyName(key) {
  if (key === '\x1b' || key === '\x03' || key === '\x60') return finish('');
  if (key === '\r' || key === '\n') {
    const v = pnInput.trim();
    if (!v) { pnMsg = 'a name is required'; nRender(); return; }
    if (!NAME_OK.test(v)) { pnMsg = `'${v}' cannot be a project name — use letters, digits, . _ or -`; nRender(); return; }
    return finish(`projectname${US}${v}`);
  }
  if (key === '\x7f' || key === '\b') { pnInput = pnInput.slice(0, -1); pnMsg = ''; }
  else {
    // A PASTE arrives as one multi-character read, so `key.length === 1` would drop it
    // silently — and a path is exactly the kind of thing that gets pasted here.
    //
    //   typedText() is the file's existing helper for this and is NOT reusable here: it
    // strips '.' and ':' because it feeds a tmux SESSION name, which cannot contain them.
    // A PROJECT name can — fleet-project's charset allows a dot — so borrowing it would
    // quietly turn `acme.api` into `acmeapi` and register a project under a name the
    // reader never typed. Whatever else arrives is shown as typed and refused, loudly, by
    // the ⏎ check above; a character removed without a word is the one outcome that
    // leaves nothing to correct.
    const t = (!key || key.startsWith('\x1b')) ? '' : [...key].filter(ch => ch >= ' ' && ch !== '\x7f').join('');
    if (t) { pnInput += t; pnMsg = ''; }
  }
  nRender();
}

// ── the stack screen ────────────────────────────────────────────────────────
// Pick sessions from ANY project in this profile and see them side by side. Every
// session in the fleet is listed, whichever project owns it, because watching one
// project's worker next to another's is the whole point of the screen.
//
// Membership lives in $CLAUDE_FLEET_DIR/stack.tsv and is owned by bin/fleet-stack —
// this screen shells out to it rather than parsing the file itself, so there is one
// parser for a format whose fields are socket-scoped on purpose (every project has a
// session called `master`, so a bare name would stack the wrong one).
const STACK_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fleet-stack');
const STACK_MIN_COLS = 30;   // must match MIN_COLS in bin/fleet-stack
function stackRun(args) {
  try {
    return execFileSync(STACK_BIN, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return ''; }
}
function stackMembers() {              // Set of "sock\tsession", live members only
  return new Set(stackRun(['members']).split('\n').filter(Boolean));
}
let sItems = [], sSel = 0, sMembers = new Set(), sMsg = '';
// TERMINAL ROW -> index into sItems, written by sRender as it emits and read by the
// click hit-test. RECORDED, not derived, and that is the point: the grid's own card
// hit-test was a formula that had to agree with the renderer, and it silently stopped
// agreeing the day a banner was added above the cards — every click resolved a row too
// low. This screen cannot drift that way, because the only thing that fills this map is
// the loop that draws the lines. A row nobody drew is a row nobody can click.
let sHitRow = new Map();
// `/` FINDS, as it does on the grid (see srchQ there for why it takes two steps): every
// printable key types into the query and the cursor follows the first match; ⏎ locks it,
// and only then do n / N step. Matching is lib/grid-search.mjs, so `bil` means here what
// it means on the desk. Two things differ, and both are this screen's job:
//   - it NARROWS rather than dims. The grid is a few cards you can see at once; this list
//     is every session in every project and is longer than the window, so a dimmed miss
//     still costs the row a match needed.
//   - SPACE IS NEVER TYPED. It toggles the session under the cursor in both steps, because
//     picking what you just found is the reason to search here, and no session or project
//     name has a space in it to lose.
let sQ = null;               // null = no search; otherwise the query ('' just after `/`)
let sTyping = false;         // true = keys type into the query; false = locked, n/N act
// A session row answers to its own name AND its project's, so `bil` finds every session
// of billing-svc as well as any session named like it. Headers are never matches: there
// is nothing to stack on a header.
function sMatches() {
  return sQ ? matchIndices(sItems, sQ, it => it.header ? null : { label: it.proj, name: it.name }) : [];
}
function sFirst() { const m = sMatches(); if (m.length) sSel = m[0]; }
// The rows the list is made of, as indices into sItems: everything, or — while a search
// matches something — the matches and the headers they sit under. A query that matches
// NOTHING leaves the whole list up, with the cursor where it was: an empty list would hide
// the cursor, and the prompt already says nothing matched.
function sView() {
  const m = sMatches();
  if (!m.length) return sItems.map((_, i) => i);
  const keep = new Set(m), view = [];
  let hdr = -1;
  sItems.forEach((it, i) => {
    if (it.header) { hdr = i; return; }
    if (keep.has(i)) { if (hdr >= 0) view.push(hdr); hdr = -1; view.push(i); }
  });
  return view;
}
const sKey = it => it && !it.header ? `${it.sock}\t${it.name}` : '';
function sBuild() {
  // The cursor is a SESSION, not a position: a session that starts or stops above it
  // shifts every index by one, and a 2.5s poll would walk the cursor off what you were
  // about to press space on.
  const was = sKey(sItems[sSel]);
  sMembers = stackMembers();
  sItems = [];
  for (const p of visibleProjects()) {
    // TABS FROM THIS FLEET ONLY. SOCK is the socket this grid was started on, so the
    // project you came from is the one whose terminal and editor you can put beside your
    // agent — which is the whole request — while every other project's tabs stay out of a
    // list you have to scroll. A tab is a real tmux session, so fleet-stack joins it like
    // any other member; nothing downstream needs to know it is a shell.
    const mine = sockOf(p) === SOCK;
    const ss = sessionStatuses(p, mine);
    if (!ss.length) continue;
    sItems.push({ header: p.name, profile: p.profile });
    // GROUPED UNDER THE SESSION THEY HANG OFF, because the reader's eye is the only thing
    // that relates them: tmux lists sessions alphabetically, so `_edit-w1` sorts nowhere
    // near `w1` and a fleet with several sessions interleaves every tab away from its
    // origin. Key on the ORIGIN, then put the agent ahead of its tabs — the agent is what
    // you are looking for and the tabs are what you might add beside it.
    const rows = ss.map(x => ({ proj: p.name, sock: x.sock, name: x.name, status: x.status, tab: isTab(x.name) }));
    rows.sort((a, b) => {
      const oa = a.name.replace(/^_(?:term|edit)-/, ''), ob = b.name.replace(/^_(?:term|edit)-/, '');
      return oa === ob ? (a.tab ? 1 : 0) - (b.tab ? 1 : 0) : (oa < ob ? -1 : 1);
    });
    for (const r of rows) sItems.push(r);
  }
  if (was) { const i = sItems.findIndex(it => sKey(it) === was); if (i >= 0) sSel = i; }
  // Land on a session, never on a project header — space/⏎ would have nothing to act on.
  if (sSel >= sItems.length) sSel = sItems.length - 1;
  if (sSel < 0) sSel = 0;
  // ...and on one the list is showing: the session under the cursor can stop matching (or
  // stop) while a search is up.
  if (sItems[sSel]?.header || !sView().includes(sSel)) {
    if (sMatches().length) sFirst(); else sMoveStack(1) || sMoveStack(-1);
  }
}
function sMoveStack(d) {               // step to the next selectable row; false if none
  const view = new Set(sView());
  for (let i = sSel + d; i >= 0 && i < sItems.length; i += d) {
    if (!sItems[i].header && view.has(i)) { sSel = i; return true; }
  }
  return false;
}
function sToggle() {
  const it = sItems[sSel];
  if (it && !it.header) { stackRun(['toggle', it.sock, it.name]); sMembers = stackMembers(); }
}
// Reverse the letters of `plain` that the search matched. Offsets are taken on the plain
// text before any colour goes in, so the padding around it is untouched.
function sMark(plain, base) {
  const sp = sQ ? matchSpan(plain, sQ) : null;
  if (!sp) return base + plain;
  return base + plain.slice(0, sp[0]) + C.rev + plain.slice(sp[0], sp[1]) + C.unrev + plain.slice(sp[1]);
}
// The search prompt, in the message slot under the count — one row, styled like the
// grid's: a yellow lead, dim prose, the keys themselves bright.
function sSearchLine() {
  const k = t => `${C.reset}${C.bold}${t}${C.dim}`;
  const m = sMatches();
  const q = clip(sQ, Math.max(8, W() - 56));
  const lead = ` ${C.yellow}${C.bold}/${C.reset}${C.bold}${q}${C.reset}${sTyping ? `${C.rev} ${C.unrev}` : ' '} `;
  if (!sQ) return lead + `${C.dim}type part of a session or project name · ${k('esc')} cancel${C.reset}`;
  if (!m.length) return lead + `${C.yellow}nothing matches '${q}'${C.reset}`;
  const n = `${m.length} match${m.length === 1 ? '' : 'es'}`;
  if (sTyping) return lead + `${C.dim}${n} · ${k('space')} add · ${k('⏎')} keep · ${k('esc')} clear${C.reset}`;
  const at = m.indexOf(sSel);
  return lead + `${C.dim}${at >= 0 ? `${at + 1} of ${m.length}` : n} · ${k('n')}/${k('N')} next/prev · ` +
    `${k('space')} add · ${k('⏎')} open the stack · ${k('/')} edit · ${k('esc')} clear${C.reset}`;
}
function sRender() {
  const memberRows = sItems.filter(it => !it.header && sMembers.has(`${it.sock}\t${it.name}`));
  const n = memberRows.length;
  // The same arithmetic bin/fleet-stack applies before it builds anything, shown here
  // so the limit is visible BEFORE you press ⏎ rather than as a message after.
  const fits = Math.max(1, Math.floor((W() + 1) / (STACK_MIN_COLS + 1)));
  // AUTOWRAP OFF for the frame: a line wider than the window would otherwise take two rows
  // and push the footer off the bottom — the same overflow as the list's, from the side.
  // The terminal clips it at the margin instead; cleanup() turns wrapping back on.
  let buf = '\x1b[?7l\x1b[H';
  buf += ` ${C.bold}stack${C.reset} ${C.dim}— several sessions on screen at once, across projects${C.reset}\x1b[K\n`;
  buf += n === 0
    ? ` ${C.dim}nothing stacked yet — ${C.reset}space${C.dim} adds the selected session${C.reset}\x1b[K\n`
    : ` ${C.green}${n} stacked${C.reset}${C.dim} · ~${Math.floor((W() - n + 1) / n)} columns each${C.reset}` +
      (n > fits ? `  ${C.red}${C.bold}this window fits ${fits} — the rest will be left out${C.reset}` : '') + '\x1b[K\n';
  buf += sMsg ? ` ${C.yellow}${sMsg}${C.reset}\x1b[K\n` : sQ != null ? sSearchLine() + '\x1b[K\n' : '\x1b[K\n';
  const STC = { working: C.cyan, 'need-you': C.red, parked: C.grey, ready: C.green, idle: C.grey, unknown: C.grey };
  // ── the window, IN LINES ──
  // Three rows above the list (title, count, message slot) and two below (a blank, the
  // footer) are always drawn, and the list gets exactly what is left. It was windowed in
  // ITEMS, and a header draws TWO lines (a blank, then its name) to a session's one, so a
  // fleet with many projects drew a frame taller than the terminal: it scrolled, and the
  // title, the count and the message slot went off the top. Measured at 58 rows with 11
  // projects and ~40 sessions, the frame started mid-list with no title at all.
  //   The window grows from the cursor outward, a row below then a row above, until the
  // next one would not fit — counting a `↑ N more` / `↓ N more` line for whichever side
  // still has rows past the edge, since that line costs a row too. The cursor is in it by
  // construction, and it sits mid-window wherever there is list on both sides of it.
  const view = sView();
  const budget = Math.max(1, H() - 5);
  const cost = i => sItems[i].header ? 2 : 1;
  const span = (a, b) => {
    let l = (a > 0 ? 1 : 0) + (b < view.length ? 1 : 0);
    for (let p = a; p < b; p++) l += cost(view[p]);
    return l;
  };
  const c = Math.max(0, view.indexOf(sSel));
  let a = c, b = Math.min(view.length, c + 1);
  // Downward, a header comes in only WITH its first session: a project name on the last
  // row with nothing under it is a heading for a list that is not there.
  for (let grew = true; grew;) {
    grew = false;
    const step = b + 1 < view.length && sItems[view[b]].header ? 2 : 1;
    if (b < view.length && span(a, b + step) <= budget) { b += step; grew = true; }
    if (a > 0 && span(a - 1, b) <= budget) { a--; grew = true; }
  }
  // A window too short for even the cursor and its markers drops the markers, never the
  // cursor: the row you are acting on is the one thing that has to be on screen.
  const marks = span(a, b) <= budget;
  const hidden = (from, to) => view.slice(from, to).filter(i => !sItems[i].header).length;
  // Three lines are always emitted above the list: the title, the count, and the message
  // slot. `row` walks with the buffer from there so a session's row is whatever line it
  // actually landed on — a header costs TWO (a blank, then its name) and a session one,
  // which is exactly the arithmetic a formula would have to duplicate and get wrong.
  let row = 3;
  sHitRow = new Map();
  if (!sItems.length) { buf += ` ${C.dim}(no live sessions in any project)${C.reset}\x1b[K\n`; row++; }
  if (marks && a > 0) {
    // ...and the project the top rows belong to, when its own header is above the window:
    // every project has a `master`, so a list that opens on one does not say whose it is.
    const top = sItems[view[a]];
    const owner = top && !top.header ? ` · ${C.reset}${C.bold}${top.proj}${C.reset}` : C.reset;
    buf += `   ${C.dim}↑ ${hidden(0, a)} more${owner}\x1b[K\n`; row++;
  }
  for (let p = a; p < b; p++) {
    const i = view[p], it = sItems[i];
    if (it.header) {
      buf += `\x1b[K\n ${sMark(it.header, C.bold + C.white)}${C.reset}${it.profile && it.profile !== 'work' ? ` ${C.yellow}${it.profile}${C.reset}` : ''}\x1b[K\n`;
      row += 2;
      continue;
    }
    row++; sHitRow.set(row, i);
    const inStack = sMembers.has(`${it.sock}\t${it.name}`);
    const sel = i === sSel;
    const box = inStack ? `${C.green}${C.bold}[✓]${C.reset}` : `${C.dim}[ ]${C.reset}`;
    // A TAB IS NOT AN AGENT, AND MUST NOT BORROW ITS VOCABULARY. Every other row's second
    // column is a turn state — working, need-you, ready — and a shell has none of those:
    // the status reader has no detector for it, so it lands on `idle`, and an `idle` row
    // beside real ones reads as an agent waiting for work you could dispatch to. Say what
    // it is instead. That is the same distinction install.sh's note draws about tabs: no
    // agent, no hooks, nothing to send to.
    const kind = it.tab ? (/^_term-/.test(it.name) ? 'terminal' : 'editor') : it.status;
    const col = it.tab ? C.yellow : (STC[it.status] || C.grey);
    // NOT the sanitised session name: the prefix is plumbing (`_` so a bare -t cannot read
    // as target syntax) and `_term-api_2` is not what anyone called that worktree. But the
    // stripped origin alone was worse — a session with both tabs open drew three rows all
    // reading `master`, distinguished only by the far column, which looks like the list
    // repeated itself. `↳` says this row HANGS OFF the one named beside it, so the origin
    // stays readable and the kind column is the difference rather than the only clue.
    const label = it.tab ? `↳ ${it.name.replace(/^_(?:term|edit)-/, '')}` : it.name;
    const nm = sMark(padEndV(label, 24), sel ? C.bold + C.white : C.reset) + C.reset;
    buf += `${sel ? `${C.bold}${C.white}▸ ` : '  '}${box} ${nm} ${col}${padEndV(kind, 10)}${C.reset}\x1b[K\n`;
  }
  if (marks && b < view.length) { buf += `   ${C.dim}↓ ${hidden(b, view.length)} more${C.reset}\x1b[K\n`; row++; }
  // The footer is PLACED on the last row rather than written after the list, so nothing
  // the list does can move it — and it is the one line that ends without a newline, since
  // a newline on the bottom row scrolls the whole frame up by one. Shortest form that fits.
  const foot = [
    '↑↓/jk/wheel move · / find · space or click add/remove · ⏎ open the stack · c clear · esc/q/` back',
    '↑↓ move · / find · space add/remove · ⏎ open · c clear · esc back',
    '/ find · space add · ⏎ open · esc back',
  ].find(f => vis(f) + 1 <= W()) || 'esc back';
  buf += `\x1b[J\x1b[${H()};1H${C.dim} ${foot}${C.reset}\x1b[K`;
  out(buf);
}
// One key while a search is up. Returns a choice to finish with, or null.
function sSearchKey(key) {
  const bs = key === '\x7f' || key === '\b';
  const enter = key === '\r' || key === '\n';
  const shorter = () => [...sQ].slice(0, -1).join('');
  if (key === '\x1b' || key === '\x03') { sQ = null; return null; }
  if (key === '\x1b[A') { sMoveStack(-1); return null; }
  if (key === '\x1b[B') { sMoveStack(1); return null; }
  if (key === ' ') { sToggle(); return null; }
  if (sTyping) {
    // Locks only onto something, as on the grid: with nothing matching there is nothing
    // for n to step through.
    if (enter) { if (sMatches().length) sTyping = false; return null; }
    if (bs) { if (!sQ) sQ = null; else { sQ = shorter(); sFirst(); } return null; }
    if (key.startsWith('\x1b')) return null;
    // Every printable key but space, in order. A space that arrives in the same read as
    // the letters before it (`bill ` while the poll held the loop) is still the toggle it
    // was typed as, on whatever those letters found.
    for (const ch of key) {
      if (ch === ' ') sToggle();
      else if (ch > ' ' && ch !== '\x7f') { sQ += ch; sFirst(); }
    }
    return null;
  }
  // LOCKED. n / N step, j / k move, ⏎ opens the stack as it does without a search, / or ⌫
  // go back to editing; q and ` clear the search before they would leave the screen.
  // Everything else is inert — `c` clearing the whole stack is not what a stray letter
  // typed into the wrong step should do.
  if (key === 'q' || key === '\x60') { sQ = null; return null; }
  if (key === '/') { sTyping = true; return null; }
  if (bs) { sTyping = true; sQ = shorter(); sFirst(); return null; }
  if (enter) {
    if (sMembers.size === 0) { sMsg = 'the stack is empty — press space on a session first'; return null; }
    return 'stackopen';
  }
  for (const ch of key) {
    if (ch === 'n' || ch === 'N') { const i = stepMatch(sMatches(), sSel, ch === 'n' ? 1 : -1); if (i >= 0) sSel = i; }
    else if (ch === 'k') sMoveStack(-1);
    else if (ch === 'j') sMoveStack(1);
    else if (ch === ' ') sToggle();
  }
  return null;
}
function onKeyStack(key) {
  // THE MOUSE, and it has to come first: an SGR event arrives as one multi-character
  // string, so every comparison below misses it and the screen redrew for nothing. The
  // tracking modes were already on for every screen — only this handler never read them.
  const mev = parseMouse(key);
  if (mev) {
    // Wheel up/down are buttons 64/65 and move the selection, which is what a wheel means
    // on a list. They arrive as a press with no release, so acting on the press is right.
    if (mev.press && (mev.button === 64 || mev.button === 65)) {
      sMoveStack(mev.button === 64 ? -1 : 1); sMsg = ''; sRender(); return;
    }
    // A left press on a drawn session row moves the cursor there AND toggles it — this is
    // a checkbox list, and a click that only moved the cursor would make the mouse a
    // slower keyboard. Rows nobody drew (the title, a group name, the footer) are absent
    // from the map, so a click there is a no-op rather than a guess at the nearest row.
    if (mev.press && mev.button === 0 && sHitRow.has(mev.y)) {
      const i = sHitRow.get(mev.y), it = sItems[i];
      if (it && !it.header) {
        sSel = i; sMsg = '';
        sToggle();
        sRender();
      }
      return;
    }
    return;   // releases, drags, right-clicks, and clicks on chrome
  }
  sMsg = '';
  if (sQ != null) { const c = sSearchKey(key); if (c) return finish(c); sRender(); return; }
  if (key === '\x1b' || key === '\x03' || key === 'q' || key === '\x60') return finish('back');
  // A RUN OF KEYS IN ONE READ is each of them. The poll walks every project's sessions
  // synchronously, and with forty of them that blocks the loop long enough that a held j,
  // or `/` and the first letters after it, arrive as one chunk — which lib/keys.mjs keeps
  // as one text event and the comparisons below never match, so a held j dropped moves.
  // Only the keys that are safe to replay: j, k and space step and toggle, and `/` hands
  // the rest of the run to the query it opens. Anything else ends the run unread, so a
  // stray paste cannot reach `c` (clear the stack) or `q`.
  if (key.length > 1 && /^[jk /]/.test(key)) {
    const run = [...key];
    for (let x = 0; x < run.length; x++) {
      const ch = run[x];
      if (ch === 'j') sMoveStack(1);
      else if (ch === 'k') sMoveStack(-1);
      else if (ch === ' ') sToggle();
      else if (ch === '/') { sQ = ''; sTyping = true; const rest = run.slice(x + 1).join(''); if (rest) sSearchKey(rest); break; }
      else break;
    }
  }
  else if (key === '\x1b[A' || key === 'k') sMoveStack(-1);
  else if (key === '\x1b[B' || key === 'j') sMoveStack(1);
  else if (key === '/') { sQ = ''; sTyping = true; }
  else if (key === ' ') sToggle();
  else if (key === 'c' || key === 'C') { stackRun(['clear']); sMembers = stackMembers(); }
  else if (key === '\r' || key === '\n') {
    if (sMembers.size === 0) sMsg = 'the stack is empty — press space on a session first';
    else return finish('stackopen');
  }
  sRender();
}

// ── dispatch ────────────────────────────────────────────────────────────────
out('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h'); // alt-screen + hide cursor + SGR mouse tracking
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.setEncoding('utf8');
process.on('SIGTERM', () => finish(''));
process.on('SIGINT', () => finish(''));
boundSyncChildren();
watchLauncher();

if (SCREEN === 'projects') {
  pBuild(); pRender(); process.stdin.on('data', keyReader(onKeyProjects));
  timer = setInterval(() => { pBuild(); pRender(); }, 2500);
  // At once, not at the next tick: the page lays itself out from the size, and until it is redrawn
  // a shrink leaves the old frame with its top cut off.
  process.stderr.on('resize', () => pRender());
} else if (SCREEN === 'addproject') {
  // --clone opens straight on the clone box (the `c` key on the add card). It starts in
  // ~/projects when there is one, since that is where a clone usually goes and HOME
  // almost never is; esc still drops you into the browser to pick somewhere else.
  if (process.argv.includes('--clone')) {
    dCloning = true;
    try { if (fs.statSync(path.join(HOME, 'projects')).isDirectory()) curDir = path.join(HOME, 'projects'); } catch {}
  }
  dBuild(); dRender(); process.stdin.on('data', keyReader(onKeyAdd));
} else if (SCREEN === 'nameproject') {
  // --select carries the folder the browser landed on; the basename pre-fills the box so
  // ⏎ alone is the whole of the common case.
  pnPath = SELECT || HOME;
  pnInput = path.basename(pnPath);
  nRender(); process.stdin.on('data', keyReader(onKeyName));
} else if (SCREEN === 'stack') {
  sBuild(); sRender(); process.stdin.on('data', keyReader(onKeyStack));
  timer = setInterval(() => { sBuild(); sRender(); }, 2500);
  // A RESIZE REDRAWS NOW, not at the next poll: the window is cut to the terminal's height,
  // and for up to 2.5s after a shrink the frame drawn for the old one scrolls the title off.
  process.stderr.on('resize', () => sRender());
} else {
  process.stdin.on('data', keyReader(onKey));
  sweepRemovingMarkers();          // a previous grid may have left one behind (see above)
  buildItems();
  // An OPEN is a return too (sinceCheck): the launcher typed into a shell is not a fleet pane.
  sinceSampleTmux(true); sinceCheck('open');
  if (!checkJump()) render();
  // At once, as on the other screens: until the next tick a shrink leaves the old frame's top cut off,
  // and the forms have no tick at all.
  process.stderr.on('resize', () => render());
  timer = setInterval(() => { sinceSampleTmux(); if (mode === 'grid') { buildItems(); if (checkJump()) return; render(); } }, 1200);
}
