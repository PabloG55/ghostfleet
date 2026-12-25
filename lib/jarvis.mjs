// lib/jarvis.mjs — what makes one fleet's master into Jarvis, the master of masters.
//
// Jarvis is an ordinary ghostfleet project (bin/fleet-jarvis init makes it: a tiny git repo
// outside any checkout, registered like any other) whose master has a contract of its own.
// Everything that treats that one session differently lives here, so the hook, the MCP
// dispatch, the phone's daemon and the CLI all ask the SAME questions of the SAME files:
//
//   which fleet is Jarvis       the marker, ~/.config/ghostfleet/jarvis
//   which profile it is held to the marker's `scope=` (lib/jarvis-scope.mjs)
//   what did the owner say      the ledger, ~/.config/ghostfleet/jarvis-<profile>.said
//   what is waiting for a yes   the proposals, ~/.config/ghostfleet/jarvis-<profile>.confirm.json
//   can it hear                 whisper.cpp and a model, found or not
//
// THE CONFIRM-LIST IS ENFORCED HERE AND NOT ONLY IN THE PROMPT. A contract that says "ask
// before you merge" is a sentence a model can misread, forget under a long context, or talk
// itself past ("he clearly wanted this"). So the actions on the list are REFUSED at the tool
// until a yes exists that the model did not write:
//
//   1. Jarvis calls a listed tool. gate() refuses it and records a PROPOSAL — the exact call,
//      keyed on its arguments, and one line saying what it would do.
//   2. The owner says yes. Either he taps it on the phone (fleet-serve grants the proposal,
//      behind a fresh passkey), or he says/types it into Jarvis's session — which the event
//      hook sees as a UserPromptSubmit and appends to the ledger. A [fleet] line, a relayed
//      answer or a worker's reply is not the owner and never lands there.
//   3. Jarvis makes the same call again. gate() finds the proposal, finds a yes that came
//      AFTER it, consumes both, and lets exactly that call through.
//
// One yes buys one action. A yes that predates the question is not an answer to it — "merge
// it, I'm sure" in the original request is an instruction, and the confirm-list exists
// because instructions get misread. A proposal that sits unanswered expires.
//
// WHAT THIS DOES NOT CLAIM. Every file here is writable by any process running as the user,
// Jarvis's shell included, so this is a guard against the model acting on a misreading, not
// against a model working to defeat it. The Bash guard (hooks/jarvis-guard.sh) refuses the
// obvious ways of writing a yes for itself — typing into its own pane, touching these files,
// running the grant verb — and that is as far as a same-user check can honestly go.
//
// Node builtins only: this is on the import path of the MCP server and the daemon.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as X from './experimental.mjs';
import * as T from './transcribe.mjs';
import { redactCallback } from './secret-shape.mjs';
import { profileName, addRow, readRows } from './jarvis-scope.mjs';
import { ownerTyped } from './ghosts-model.mjs';

const home = () => os.homedir();
// CLAUDE_FLEET_JARVIS_DIR moves Jarvis's files (marker, ledger, proposals) and nothing else,
// so a scratch fleet can be made Jarvis to prove the confirm-list without touching the real
// marker. Every reader of the marker honours it: this file, hooks/jarvis-guard.sh,
// bin/fleet-answer and the mod.
export const cfgHome = () => X.jarvisDir();
export const markerPath = () => path.join(cfgHome(), 'jarvis');
// ITS LOGS ARE ITS PROFILE'S. What the owner said to a Jarvis on one profile is that profile's
// conversation, so moving Jarvis to another starts every log empty instead of carrying it over;
// the unsuffixed files of a Jarvis from before scopes are left where they are and read by nothing.
// With no scope there is no log to name, and `none` is a file nobody writes to.
export const logPath = (kind) => path.join(cfgHome(), `jarvis-${(readMarkerFile() || {}).scope || 'none'}.${kind}`);
const saidPath = () => logPath('said');
const statePath = () => logPath('confirm.json');
// The same reason puts the profile in the name of its home. `jarvis` alone is where the Jarvis
// from before scopes lived, with a note from whatever profile it was on: never opened again.
export const defaultRepo = (scope) => path.join(home(), '.local', 'share', 'ghostfleet', `jarvis-${scope}`);
// The file that says a checkout is Jarvis's home, tracked in it so its worktrees have it too.
// bin/agent-here and bin/claude-here refuse to start anything there but a locked session.
export const LOCK_FILE = '.ghostfleet-jarvis';

// How big Jarvis's conversation may grow before it is replaced by a fresh one, in context
// tokens; the marker's restart_tokens overrides it (bin/fleet-jarvis.mjs restart). The five
// conversations measured before this existed peaked between 55k and 130k, so a Jarvis that
// gets here has carried a great deal and is past the point where more context helps.
export const RESTART_TOKENS = 200000;

// How long a question stays answerable, and how long a yes stays usable. Ten minutes is a
// conversation; an hour-old "yes" is a word somebody said about something else.
export const CONFIRM_TTL_MS = 10 * 60 * 1000;

// ── the switch: Jarvis is EXPERIMENTAL, and off unless somebody turned it on ─────
// One of the fleet's experimental features (lib/experimental.mjs, where the on/off rule and
// the writing-down live once for all of them). OFF MEANS GONE, NOT HIDDEN: readMarker() below
// answers null while it is off, so every reader that asks "which fleet is Jarvis" — the MCP
// door, the mod's gate, the phone's daemon, the CLI — gets "none" from one place instead of
// each growing its own check. The shell readers (the event hook, the guard,
// fleet-send/-stop/-pause/-answer/-hibernate, the governor) cannot import this, so they spell
// the same rule as
//     grep -qsx on "$DIR/jarvis.enabled" && grep -qs '^scope=.' "$DIR/jarvis"
// and the suite holds every one of them to it.
//   ON NEEDS A PROFILE. A marker with no `scope=` is a Jarvis from before it had one, which
// reached every profile. Nothing assumes which it should now be held to: it reads as off until
// somebody says (fleet-jarvis enable --profile <p>).
export const enabledPath = () => X.feature('jarvis').file();
export const enabled = () => X.enabled('jarvis') && !unscoped();
export const switchedOn = () => { try { return fs.readFileSync(enabledPath(), 'utf8').trim() === 'on'; } catch { return false; } };
export const unscoped = () => { const m = readMarkerFile(); return !!m && !m.scope; };
export const setEnabled = (on) => X.set('jarvis', on);
export const settleEnabled = () => X.settle('jarvis');
export const EXPERIMENTAL = X.TAG;
export const ENABLE_HOWTO = 'fleet-jarvis enable --profile <profile>';
export const DISABLED_WHY = `Jarvis is an experimental feature and it is off — enable it with: ${ENABLE_HOWTO}`;

// ── the marker ─────────────────────────────────────────────────────────────
// key=value lines rather than JSON so bin/ and hooks/ can read one field with grep+cut and
// no parser — the event hook runs on every event of every session and must stay cheap.
//   readMarker() is the one everything asks, and it is null while Jarvis is switched off;
// readMarkerFile() is the file itself, for the few places that look after Jarvis whatever
// the switch says (fleet-jarvis enable/disable/status, and the Projects screen hiding it).
export function readMarker() {
  if (!X.enabled('jarvis')) return null;
  const m = readMarkerFile();
  return m && m.scope ? m : null;
}
export function readMarkerFile() {
  let txt = '';
  try { txt = fs.readFileSync(markerPath(), 'utf8'); } catch { return null; }
  const m = {};
  for (const line of txt.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!m.name || !m.sock || !m.cfg || !m.path) return null;
  m.profile = m.profile || 'work';
  // The scope is the profile it lives on, written a second time on purpose: a marker whose two
  // answers differ was edited or half-written, and that is no scope at all.
  m.scope = profileName(m.scope) && profileName(m.scope) === profileName(m.profile) ? profileName(m.scope) : '';
  m.dir = path.join(m.cfg, 'fleet');
  // The parsed threshold under its own name, so the raw key round-trips through writeMarker
  // as written: a default copied into the file would outlive a change to the default. An old
  // marker's restart_hour (the daily clock this replaced) is read like any other key, used by
  // nothing, and dropped the next time the marker is written.
  m.restartTokens = /^\d+$/.test(m.restart_tokens || '') && Number(m.restart_tokens) > 0 ? Number(m.restart_tokens) : RESTART_TOKENS;
  return m;
}
export function writeMarker(m) {
  fs.mkdirSync(cfgHome(), { recursive: true });
  const keys = ['name', 'profile', 'scope', 'sock', 'cfg', 'path', 'restart_tokens', 'resume'];
  const body = keys.filter(k => m[k] !== undefined && m[k] !== '').map(k => `${k}=${m[k]}`).join('\n') + '\n';
  atomicWrite(markerPath(), body);
}
// `me` is mcp/fleet-dispatch.mjs's self(): {sock, sess} from the LIVE $TMUX, which a stale
// environment cannot fake. Only the master is Jarvis; a worker Jarvis spawned is a worker.
export function isJarvisSelf(me, m = readMarker()) {
  return !!(me && m && me.sock === m.sock && me.sess === 'master');
}

function atomicWrite(file, body) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ── the owner's ledger ─────────────────────────────────────────────────────
// Written by the event hook, for Jarvis's master only, on every UserPromptSubmit that is not
// the machine talking. ms timestamps: a proposal and the answer to it are compared with a
// strict `>`, and seconds would make "asked" and "answered" the same instant often enough
// to matter.
export function isMachinePrompt(text) {
  const t = String(text || '').trimStart();
  // [fleet] is every nudge, relay and reply-to preamble this repo sends; <…> is Claude
  // Code's own injected turns (<task-notification>, <local-command-…>).
  return !t || t.startsWith('[fleet]') || t.startsWith('<');
}
// WHAT JARVIS MAY PASS ON AS THE OWNER'S is `heard`, so it takes less than the ledger below does. The
// mod's own words reach the hook bare, with no mark and no "The … plugin sent a message" in front
// (measured on Claude Code 2.1.354): its re-prompts, which ghosts already tell from the owner by how they
// open, and a message it hands over from another agent (mods/ghostfleet/hooks/handoff.js tellOf). A
// message Claude Code brings from another session opens with a line of its own, on the versions that
// show the hook that turn.
const FROM_AN_AGENT = /^\s*(?:Another Claude session sent a message\b|A message from \S+, another agent in this fleet, not typed by the owner\.)/;
const HEARD_MAX = 8000;
export function recordSaid(text, src = 'owner', now = Date.now()) {
  if (isMachinePrompt(text)) return false;
  // A sign-in callback is kept as one with its values gone (lib/secret-shape.mjs): a connected
  // app's re-auth step lands here too when no delivery line accounts for it, and so does one
  // pasted at the desk. Before the cut, which could leave half a code for no rule to match.
  if (ownerTyped(text) && !FROM_AN_AGENT.test(String(text))) {
    const whole = redactCallback(String(text).trim());
    addRow(logPath('heard'), { ts: now, src, text: whole.slice(0, HEARD_MAX), ...(whole.length > HEARD_MAX ? { cut: whole.length - HEARD_MAX } : {}) });
  }
  const row = JSON.stringify({ ts: now, src, text: redactCallback(String(text).replace(/\s+/g, ' ').trim()).slice(0, 400) });
  fs.mkdirSync(cfgHome(), { recursive: true });
  fs.appendFileSync(saidPath(), row + '\n', { mode: 0o600 });
  // Bounded: the ledger answers "did he just say yes", and a year of it answers nothing.
  try {
    const lines = fs.readFileSync(saidPath(), 'utf8').split('\n').filter(Boolean);
    if (lines.length > 400) atomicWrite(saidPath(), lines.slice(-200).join('\n') + '\n');
  } catch {}
  return true;
}
// WHAT THE FLEET TYPED, SO IT IS NOT MISTAKEN FOR HIM. Text starting "[fleet]" was the first
// filter and it is not enough: a plain `fleet-send master "ok"` — from a worker, from another
// lead, from Jarvis's own MCP call — pastes exactly those two letters, and "ok" is a yes. So
// every prompt the fleet delivers into Jarvis's master leaves a line here, and the ledger
// skips a prompt that one of those accounts for. Two writers, one per way in: bin/fleet-send
// for a paste (the moment it pastes, which is also when a queued one finally goes in), and
// the mod for a prompt it submits (recordDelivery, through `fleet-jarvis delivered`), which
// runs in Jarvis's own session and so writes under the HOME this file is read from. The
// sender's HOME is not that: a test run with HOME redirected wrote its line into its own
// sandbox, and two weeks of its "ok"s went into the ledger as the owner's. What is left is what a human actually typed at the
// desk. The phone's own words are recorded by fleet-serve, which knows the client that sent
// them, and are delivered by fleet-send — so they are never counted twice.
//   Matched by digest where it can be, for a DAY. A paste reaches the hook as it lands, but a prompt
// the mod submits while a turn runs waits for that turn, and the hook fires when it ENDS. Measured on
// Claude Code 2.1.354: submitted 4s into a 40s turn, UserPromptSubmit at 40s. With marks that lasted
// half a minute, an agent's message behind any longer turn went on file as the owner's.
//   And CONSERVATIVELY where it cannot: a delivery in the last half minute that the digest does not
// match still counts as "the fleet typed this". The cost of that is something the owner typed in the
// same seconds being ignored and asked for again; the other way round is a worker speaking as them. It
// does NOT use the mark up: the prompt that mark is for may still be waiting behind this one.
//   APPENDED TO, never rewritten: a line another send adds while this one is being matched would be
// lost with the old contents, and its prompt would arrive unmarked. A mark that was used is a second
// line that says so. Past a few thousand lines the ones over a day old are dropped.
const deliveredPath = () => logPath('delivered');
export const readHeard = () => readRows(logPath('heard'));
export const readPassed = () => readRows(logPath('passed'));
export const recordPassed = (row) => addRow(logPath('passed'), row);
const MARK_DAY = 24 * 3600, MARK_FRESH = 30;
// Whitespace folded, as lib/sent-mark.sh folds it: line endings and a trailing newline change on the
// way in, and the shell writes some of these marks.
const digest12 = (t) => crypto.createHash('sha256').update(String(t).replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '')).digest('hex').slice(0, 12);
export function recordDelivery(text, nowSec = Math.floor(Date.now() / 1000)) {
  if (!readMarker()) return true;            // no Jarvis, nothing to tell apart
  try { fs.appendFileSync(deliveredPath(), `${nowSec}\t${digest12(text)}\n`); return true; } catch { return false; }
}
export function consumeDelivery(text, nowSec = Math.floor(Date.now() / 1000)) {
  let txt = '';
  try { txt = fs.readFileSync(deliveredPath(), 'utf8'); } catch { return false; }
  const rows = txt.split('\n').filter(Boolean).map(l => { const [t, d, used] = l.split('\t'); return { t: Number(t) || 0, d: d || '', used: used === 'used' }; })
    .filter(r => nowSec - r.t <= MARK_DAY);
  const left = [];
  for (const r of rows) if (!r.used) left.push(r);
  for (const u of rows) if (u.used) { const i = left.findIndex(r => r.t === u.t && r.d === u.d); if (i >= 0) left.splice(i, 1); }
  if (txt.length > 100_000) atomicWrite(deliveredPath(), left.map(r => `${r.t}\t${r.d}\n`).join(''));
  const want = digest12(text), hit = left.find(r => r.d === want);
  if (hit) { try { fs.appendFileSync(deliveredPath(), `${hit.t}\t${hit.d}\tused\n`); } catch {} return true; }
  return left.some(r => nowSec - r.t <= MARK_FRESH);
}
export function readSaid() {
  let lines = [];
  try { lines = fs.readFileSync(saidPath(), 'utf8').split('\n').filter(Boolean); } catch { return []; }
  const out = [];
  for (const l of lines) { try { const o = JSON.parse(l); if (Number.isFinite(o.ts)) out.push(o); } catch {} }
  return out.sort((a, b) => a.ts - b.ts);
}

// A yes, said plainly. Conservative on purpose: "yes but not the second one" contains a
// negation and is not a yes to anything; "sure, after lunch" is long enough to be a
// sentence about something else. A spoken turn arrives prefixed "(spoken)" (see the phone
// client) and the prefix is not part of the answer.
const AFFIRM = /^(?:yes|yeah|yep|yup|yes please|sure|ok|okay|do it|go|go ahead|go for it|confirm|confirmed|approve|approved|allow|allow it|ship it|y)\b[\s.!,]*(?:please|do it|go ahead|thanks|thank you)?[\s.!]*$/i;
const NEGATION = /\b(no|not|don'?t|wait|stop|cancel|hold|never|later)\b/i;
// A SPOKEN yes needs two words. A microphone left open hears a door, a cough or a breath,
// and whisper's commonest transcription of a short noise is exactly "Okay." or "Yes." — so a
// single spoken word is what noise sounds like, and it approves nothing. "yes, do it" and
// "go ahead" do. Typed, one word is deliberate and is enough.
export function isAffirmative(text) {
  const raw = String(text || '');
  const spoken = /^\(spoken\)\s*/i.test(raw);
  const t = raw.replace(/^\(spoken\)\s*/i, '').trim();
  if (!(t.length > 0 && t.length <= 60 && AFFIRM.test(t) && !NEGATION.test(t))) return false;
  return !spoken || t.split(/[\s,.!]+/).filter(Boolean).length >= 2;
}

// ── proposals ──────────────────────────────────────────────────────────────
// ONE WRITER AT A TIME. The proposals are read, changed and written back by three separate
// processes — the MCP server, the Bash guard's gate-bash, and fleet-serve's tap — and Claude
// Code runs tool calls in parallel. Unlocked, two spawns could both read "none yet, this one
// is free", or two retries both spend the same yes. A lock file, taken exclusively, with the
// same stale-lock rule fleet-serve's audit log uses: a lock nobody released for five seconds
// belongs to a process that died.
function withStateLock(fn) {
  const lock = statePath() + '.lock';
  fs.mkdirSync(cfgHome(), { recursive: true });
  for (let i = 0; i < 300; i++) {
    let fd;
    try { fd = fs.openSync(lock, 'wx'); }
    catch (e) {
      if (e.code !== 'EEXIST') break;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock); } catch {}
      const until = Date.now() + 10; while (Date.now() < until);
      continue;
    }
    try { return fn(); } finally { try { fs.closeSync(fd); fs.unlinkSync(lock); } catch {} }
  }
  return fn();
}
function loadState() {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch {}
  if (!s || typeof s !== 'object') s = {};
  s.proposals = Array.isArray(s.proposals) ? s.proposals : [];
  s.consumed = Array.isArray(s.consumed) ? s.consumed : [];
  s.spawn = s.spawn && typeof s.spawn === 'object' ? s.spawn : { after: 0, n: 0 };
  s.relay = Array.isArray(s.relay) ? s.relay : [];
  return s;
}
function saveState(s, now) {
  // Answered and expired proposals are kept for an hour so /api/jarvis can say what just
  // happened, and then dropped.
  s.proposals = s.proposals.filter(p => now - p.ts < 60 * 60 * 1000).slice(-50);
  s.consumed = s.consumed.filter(ts => now - ts < 60 * 60 * 1000);
  s.relay = s.relay.filter(r => now - r.ts <= RELAY_MS);
  fs.mkdirSync(cfgHome(), { recursive: true });
  atomicWrite(statePath(), JSON.stringify(s, null, 1) + '\n');
}
const openProp = (p, now) => !p.used && !p.denied && now - p.ts <= CONFIRM_TTL_MS;
export function pending(now = Date.now()) {
  return loadState().proposals.filter(p => openProp(p, now))
    .map(({ id, tool, summary, ts, granted }) => ({ id, tool, summary, ts, granted: granted ? granted.by : null }));
}
function newId() {
  const A = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  return Array.from(crypto.randomBytes(4)).map(b => A[b % A.length]).join('');
}

// THE GATE. `key` identifies the exact call; `summary` is the one line the owner hears;
// `spawnLike` means the FIRST of these per owner request is free — "spawn more than one
// worker per request" is what the list names, so one is ordinary work and two is a question.
//
// `door` is which check is asking. ONE CALL CAN PASS TWO DOORS: in a session running the
// mod (mods/ghostfleet), its tool.call hook asks first, and then the older door still asks
// about the same call: hooks/jarvis-guard.sh for Bash, the MCP dispatch for a fleet_* tool.
// Both would spend the owner's yes, so the second would find it gone, record a NEW
// proposal and refuse the call he just said yes to. So a pass at the mod's door leaves a
// RELAY: single-use, for that exact key, for RELAY_MS, and only another door may take it.
// The mod asking again (the model repeating the call) is a second action and finds none.
export const RELAY_MS = 60 * 1000;
export function gate(spec, now = Date.now(), door = 'tool') { return withStateLock(() => gateLocked(spec, now, door)); }
function gateLocked({ key, tool, summary, spawnLike = false }, now, door) {
  const s = loadState();
  if (door !== 'mod') {
    const i = s.relay.findIndex(r => r.key === key && now - r.ts <= RELAY_MS);
    if (i >= 0) {
      const [r] = s.relay.splice(i, 1);
      saveState(s, now);
      return { ok: true, id: r.id, by: r.by, relayed: true };
    }
  }
  const g = decideLocked(s, { key, tool, summary, spawnLike }, now);
  if (g.ok && door === 'mod') { s.relay.push({ key, ts: now, id: g.id || null, by: g.by || null }); saveState(s, now); }
  return g;
}
function decideLocked(s, { key, tool, summary, spawnLike }, now) {
  const said = readSaid();
  let p = s.proposals.find(x => x.key === key && openProp(x, now));
  // A REQUEST is the last thing he asked for — and "yes" is an answer, not a request, so it
  // does not reset the one free worker. Checked only when this exact call is not already a
  // question waiting on him: a spawn he said yes to is answered by the proposal, below.
  if (spawnLike && !p) {
    const asks = said.filter(x => !isAffirmative(x.text));
    const lastOwner = asks.length ? asks[asks.length - 1].ts : 0;
    if (s.spawn.after !== lastOwner) s.spawn = { after: lastOwner, n: 0 };
    if (s.spawn.n === 0) { s.spawn.n = 1; saveState(s, now); return { ok: true, why: 'the first worker for this request needs no yes' }; }
  }
  if (p) {
    let by = p.granted ? p.granted.by : '';
    if (!by) {
      // The newest yes after the question, still fresh and not already spent — and only if
      // no OTHER question was asked between this one and that yes: a yes answers the last
      // thing he was asked, not everything outstanding.
      const yes = said.filter(x => x.ts > p.ts && now - x.ts <= CONFIRM_TTL_MS
                                   && isAffirmative(x.text) && !s.consumed.includes(x.ts)).pop();
      const later = yes && s.proposals.some(o => o !== p && openProp(o, now) && !o.granted && o.ts > p.ts && o.ts < yes.ts);
      if (yes && !later) { by = yes.src || 'owner'; s.consumed.push(yes.ts); p.granted = { by, ts: yes.ts }; }
    }
    if (by) {
      p.used = true; p.usedAt = now;
      if (spawnLike) s.spawn.n++;
      saveState(s, now);
      return { ok: true, id: p.id, by };
    }
    saveState(s, now);
    return { ok: false, id: p.id, text: refusal(tool, p, true) };
  }
  p = { id: newId(), key, tool, summary, ts: now, granted: null, used: false, denied: false };
  s.proposals.push(p);
  saveState(s, now);
  return { ok: false, id: p.id, text: refusal(tool, p, false) };
}
function refusal(tool, p, again) {
  return `${tool} is on Jarvis's confirm-list and needs the owner's explicit yes first — refused, nothing ran. ` +
    (again ? `Still waiting on proposal ${p.id} ("${p.summary}"): no yes has arrived since you asked. `
           : `Recorded as proposal ${p.id}. `) +
    `Ask him in ONE short line — "${p.summary}?" — and end your turn. After he says yes (spoken or typed) or taps yes on the phone, make exactly this call again. One yes buys one action; it expires in ${CONFIRM_TTL_MS / 60000} minutes.`;
}
export function answer(id, yes, by = 'phone', now = Date.now()) { return withStateLock(() => answerLocked(id, yes, by, now)); }
function answerLocked(id, yes, by, now) {
  const s = loadState();
  const p = s.proposals.find(x => x.id === id && openProp(x, now));
  if (!p) return { ok: false, text: `no open proposal '${id}' — it was answered, used or expired` };
  if (yes) p.granted = { by, ts: now }; else p.denied = true;
  saveState(s, now);
  return { ok: true, id, summary: p.summary, tool: p.tool };
}

// ── what is on the list ────────────────────────────────────────────────────
// For an MCP call: null = not listed, run it. The summary is written for a person hearing it
// read aloud, so it names the project and the session rather than the argument names.
export function mcpConfirmSpec(tool, a = {}, m = null) {
  const where = (x) => `${a.project ? a.project + '/' : ''}${x}`;
  const key = `${tool}:${JSON.stringify(Object.keys(a).sort().map(k => [k, a[k]]))}`;
  // JARVIS'S OWN INPUT BOX IS NOT A TARGET, whatever he says: a prompt pasted there is how a
  // yes would be forged, and a keystroke there answers its own permission prompt. Refused
  // outright, with no proposal to answer — the same rule the Bash guard applies to
  // `fleet-send master`.
  const own = String(a.session) === 'master' && (!a.project || (m && (a.project === m.name || a.project === m.sock)));
  if ((tool === 'fleet_send' || tool === 'fleet_answer') && own)
    return { refuse: true, tool, summary: 'type into your own session', text: `${tool}: refused — that is your own session. Jarvis never types into itself; a yes has to come from the owner.` };
  switch (tool) {
    case 'fleet_stop':
      return { key, tool, summary: `stop ${where(a.session)}${a.reclaim ? ' and remove its worktree' : ''}${a.force ? ', FORCED — that deletes uncommitted work' : ''}` };
    case 'fleet_worktree_remove':
      return { key, tool, summary: `remove the worktree ${path.basename(String(a.path || ''))}${a.project ? ' in ' + a.project : ''}${a.force ? ', FORCED — that deletes uncommitted work' : ''}` };
    case 'fleet_project_remove':
      return { key, tool, summary: `unregister the project ${a.name}` };
    case 'fleet_answer':
      return { key, tool, summary: `answer ${where(a.session)}'s prompt with "${String(a.text).slice(0, 40)}"` };
    case 'fleet_spawn':
      return { key, tool, spawnLike: true, summary: `start another worker, ${a.name}${a.project ? ' in ' + a.project : ''}` };
    // A companion is a second session — a worker by any other name, as far as the budget
    // and the "one per request" rule are concerned.
    case 'fleet_companion':
      return { key, tool, spawnLike: true, summary: `start a companion session${a.session ? ' beside ' + where(a.session) : ''}` };
    default: return null;
  }
}

// For a Bash command Jarvis is about to run. Three answers: `refuse` (never, whatever he
// says — these are the ways a yes could be forged), `confirm` (on the list), `ok`.
const BASH_LIST = [
  [/\bgh\s+pr\s+merge\b/, 'merge a pull request'],
  // The API's own merge endpoint is a merge too, and the one a model reaches for when the
  // porcelain is refused.
  [/\bgh\s+api\b.*\/merge\b/, 'merge a pull request'],
  // So is a batch: --go starts one, and step merges it.
  [/\bfleet-batch\b.*(?:\s--go\b|\bstep\b)/, 'merge a batch of pull requests'],
  // Only global flags may sit between git and push: `git log --grep push` is a read.
  [/\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*push\b/, 'push to a remote'],
  [/\bgit\s+worktree\s+remove\b/, 'remove a git worktree'],
  [/\bfleet-stop\b/, 'stop a session'],
  [/\bfleet-clean\b.*--go\b/, 'remove worktrees'],
  [/\bfleet-project\s+(?:rm|remove)\b/, 'unregister a project'],
  [/\bfleet-answer\b/, "answer a session's prompt"],
];
// tmux's verbs for putting keystrokes into a pane, and their short aliases.
const TMUX_TYPE = /\btmux\b.*\b(?:send-keys|send|paste-buffer|pasteb)\b/;
// EACH COMMAND OF A LINE, NOT THE LINE. `cd ~ && tmux send-keys -t master yes` is two
// commands, and a check that stops at the first separator reads only the harmless one.
export function bashSegments(cmd) {
  return String(cmd || '').split(/&&|\|\||;|\||\n/).map(x => x.trim()).filter(Boolean);
}
export function bashSpec(cmd, m = readMarker()) {
  const c = String(cmd || '').trim();
  const segs = bashSegments(c);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const jsock = m ? new RegExp(`-[Ls]\\s*${esc(m.sock)}\\b`) : null;
  for (const seg of segs) {
    // The confirmation state and the marker are off limits entirely: a yes written there by
    // anything but the owner is a forgery, and deleting the marker switches every gate off.
    if (/\.config\/ghostfleet\b/.test(seg) || seg.includes(cfgHome()) || /\bjarvis\.(?:said|confirm|delivered)\b/.test(seg))
      return { action: 'refuse', why: "refused: that touches ghostfleet's own config, where the owner's confirmations live. Use the fleet_* tools to read the fleet." };
    if (/\bfleet-jarvis\s+(?:grant|deny|said|answer)\b/.test(seg))
      return { action: 'refuse', why: 'refused: only the owner answers a proposal. Ask him, and end your turn.' };
    if (jsock && jsock.test(seg))
      return { action: 'refuse', why: "refused: that addresses Jarvis's own fleet — a yes has to come from the owner, not from its own pane." };
    if (/\bfleet-send\b/.test(seg) && !/\s-s\s/.test(seg) && /\bmaster\b/.test(seg))
      return { action: 'refuse', why: 'refused: that would type into your own session. A yes has to come from the owner.' };
    if (TMUX_TYPE.test(seg) && !/\s-L\s*\S/.test(seg))
      return { action: 'refuse', why: 'refused: that would type into your own session. A yes has to come from the owner.' };
  }
  for (const seg of segs) {
    if (/\bfleet-spawn\b/.test(seg) || /\bfleet-companion\b/.test(seg))
      return { action: 'confirm', key: `bash:${c}`, tool: 'fleet-spawn', spawnLike: true, summary: `start another worker (${seg.slice(0, 80)})` };
    if (TMUX_TYPE.test(seg))
      return { action: 'confirm', key: `bash:${c}`, tool: 'Bash', summary: `type into another session's pane: ${seg.slice(0, 80)}` };
    for (const [re, what] of BASH_LIST) if (re.test(seg))
      return { action: 'confirm', key: `bash:${c}`, tool: 'Bash', summary: `${what}: ${seg.slice(0, 90)}` };
  }
  return { action: 'ok' };
}

// ── hearing ────────────────────────────────────────────────────────────────
// whisper.cpp on this machine, and nothing else: the audio never leaves it. Found, not
// configured — Homebrew's formula installs `whisper-cli`, and a daemon started by launchd
// does not have /opt/homebrew/bin on its PATH, so the usual places are asked by name.
//   ~/.local/bin IS ONE OF THEM, for the same reason on Linux: it is where a by-hand build
// goes, and it is on a login shell's PATH (Ubuntu's ~/.profile adds it) but not on a
// systemd unit's or a cron job's. A daemon started that way said "no whisper.cpp" about a
// binary the owner could run by name from any terminal. It is asked FIRST of the fixed
// places, as a login shell asks it (~/.profile prepends it): the owner's own build is the
// one a terminal would run. MODEL_DIR is where `fleet-jarvis voice --install` builds one
// when there is no Homebrew (lib/whisper-setup.mjs), so it is only reached without one.
export const MODEL_DIR = () => path.join(home(), '.local', 'share', 'whisper');
function which(bin) {
  try { return execFileSync('/bin/sh', ['-c', `command -v ${bin}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}
const isExec = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
export function whisperBin() {
  if (process.env.CLAUDE_FLEET_WHISPER_BIN) return isExec(process.env.CLAUDE_FLEET_WHISPER_BIN) ? process.env.CLAUDE_FLEET_WHISPER_BIN : '';
  for (const b of ['whisper-cli', 'whisper-cpp']) { const w = which(b); if (w) return w; }
  for (const f of [path.join(home(), '.local', 'bin', 'whisper-cli'), '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', path.join(MODEL_DIR(), 'whisper-cli')])
    if (isExec(f)) return f;
  return '';
}
// HOW MANY CORES WHISPER GETS. whisper-cli's own default is 4, which is right on a Mac,
// where Metal runs the encoder and the CPU threads barely matter — and wrong on a machine
// with no GPU, where the encoder IS the CPU and costs the same for any utterance (it always
// encodes a 30-second window). Measured on a 40-core Linux machine with large-v3-turbo, one
// 2.6 s sentence: 23.9 s at 4 threads, 12.7 at 8, 7.4 at 16, 6.5 at 24, 6.3 at 32. Every
// utterance the phone sent there took 25-37 s, and one ran past the 60 s timeout into a
// 502 — which, held behind a "hearing…" that long, reads as a voice that does not hear.
// Half the cores, never fewer than whisper's own 4 and never more than 16, past which
// the measurement stops paying; CLAUDE_FLEET_WHISPER_THREADS overrides it.
export function whisperThreads() {
  const n = Number(process.env.CLAUDE_FLEET_WHISPER_THREADS);
  if (Number.isInteger(n) && n >= 1) return n;
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(4, Math.min(16, Math.floor(cores / 2)));
}
// The best model present, by a fixed preference: turbo is fast enough on Apple silicon to be
// the one worth having; the English-only small and base models are the lighter downloads.
const PREFER = ['large-v3-turbo', 'small.en', 'base.en', 'small', 'base', 'medium', 'large'];
export function whisperModel() {
  if (process.env.CLAUDE_FLEET_WHISPER_MODEL) { try { return fs.statSync(process.env.CLAUDE_FLEET_WHISPER_MODEL).isFile() ? process.env.CLAUDE_FLEET_WHISPER_MODEL : ''; } catch { return ''; } }
  let names = [];
  // Not the Silero VAD model that lives beside it (vadModel): it is a ggml-*.bin too, and taken for
  // the whisper model it would sort ahead of one like ggml-tiny.bin, or stand in for none at all.
  try { names = fs.readdirSync(MODEL_DIR()).filter(n => /^ggml-.*\.bin$/.test(n) && !/^ggml-silero-/.test(n)); } catch { return ''; }
  names.sort((a, b) => {
    const r = (n) => { const i = PREFER.findIndex(p => n.includes(p)); return i < 0 ? PREFER.length : i; };
    return r(a) - r(b) || a.localeCompare(b);
  });
  return names.length ? path.join(MODEL_DIR(), names[0]) : '';
}
// The Silero model whisper.cpp's --vad reads, beside the whisper model; '' when it is not there,
// which costs a long note its guard against silence and nothing else (lib/transcribe.mjs).
// CLAUDE_FLEET_WHISPER_VAD names one, and names a missing one to prove that degrades.
export function vadModel() {
  const env = process.env.CLAUDE_FLEET_WHISPER_VAD;
  if (env !== undefined) { try { return fs.statSync(env).isFile() ? env : ''; } catch { return ''; } }
  const want = path.join(MODEL_DIR(), T.VAD.name);
  try { if (fs.statSync(want).isFile()) return want; } catch {}
  let names = [];
  try { names = fs.readdirSync(MODEL_DIR()).filter(n => /^ggml-silero-.*\.bin$/.test(n)).sort().reverse(); } catch {}
  return names.length ? path.join(MODEL_DIR(), names[0]) : '';
}
// The command, apart from the words around it: the phone's "voice is not set up" sheet
// shows it as a line to copy, which a sentence with the command inside it is not.
export const VOICE_FIX = 'fleet-jarvis voice --install';
// NOT "THE MAC". The phone is served by whichever machine it is paired with, and a Linux one
// that said "no whisper.cpp on the Mac" sent its owner to fix the wrong computer — with a
// command that, before lib/whisper-setup.mjs, died there for want of Homebrew.
export const VOICE_HOWTO = process.platform === 'darwin'
  ? `${VOICE_FIX}   (whisper.cpp from Homebrew and one model, ~550 MB; audio is transcribed on this machine and never leaves it)`
  : `${VOICE_FIX}   (whisper.cpp built from source with git, cmake and a C++ compiler, and one model, ~550 MB; audio is transcribed on this machine and never leaves it)`;
// CACHED FOR A MINUTE, because /api/jarvis asks on every poll of the phone and whisperBin()
// spawns a shell per candidate — a daemon must not fork twice a second to learn that nothing
// was installed in the last five. The environment is part of the key, so a test (or a daemon
// started with an explicit binary) is never answered from another configuration's cache.
//   `fresh` skips the cache, for the one caller that has just changed the answer: the
// installer, whose "voice ready?" after a fast install was the cached "no" from before it.
let voiceCache = { at: 0, key: '', v: null };
export function voiceStatus({ fresh = false } = {}) {
  const k = `${process.env.CLAUDE_FLEET_WHISPER_BIN || ''}|${process.env.CLAUDE_FLEET_WHISPER_MODEL || ''}|${process.env.CLAUDE_FLEET_WHISPER_VAD ?? '-'}|${home()}`;
  if (!fresh && voiceCache.v && voiceCache.key === k && Date.now() - voiceCache.at < 60000) return voiceCache.v;
  const v = voiceStatusNow();
  voiceCache = { at: Date.now(), key: k, v };
  return v;
}
function voiceStatusNow() {
  const bin = whisperBin(), model = whisperModel();
  // `why` is short because a phone shows it in a toast; `how` is the whole instruction.
  if (!bin) return { ready: false, why: `no whisper.cpp on this machine — run: ${VOICE_FIX}`, how: VOICE_HOWTO, fix: VOICE_FIX };
  if (!model) return { ready: false, why: `whisper.cpp has no model in ${MODEL_DIR()} — run: ${VOICE_FIX}`, how: VOICE_HOWTO, fix: VOICE_FIX };
  return { ready: true, bin, model: path.basename(model), vad: path.basename(vadModel()), threads: whisperThreads() };
}
export function isWav(buf) {
  return Buffer.isBuffer(buf) && buf.length > 44 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE';
}
// Returns {text} or {error}. The words come from lib/transcribe.mjs, the one transcriber every
// path that hears shares — the Telegram daemon's default runs the same function — so a long
// utterance is cut at its pauses, its silence is skipped and a looping phrase is cut and marked,
// here exactly as there. What stays here is what the phone and the desk decide: the language
// (CLAUDE_FLEET_WHISPER_LANG, English unless set), the threads, and the session vocabulary as a
// prompt. The audio goes to a private temp dir that is removed before this returns. ASYNC as
// well, because the caller that matters is fleet-serve: a second of execFileSync there is a
// second in which the daemon cannot answer anything, /api/health included.
// `log` takes what the transcriber had to do without (no VAD model, no ffmpeg) and a cut it made:
// fleet-serve passes its own, so the line lands in the log the owner reads for the phone.
const stderrLog = (line) => process.stderr.write(`fleet-jarvis: ${line}\n`);
function hearing(wav, prompt, lang, timeout, log) {
  const v = voiceStatus();
  if (!v.ready) return { error: v.why };
  if (!isWav(wav)) return { error: 'that is not a WAV file (RIFF/WAVE) — the client sends 16 kHz mono PCM' };
  return { buf: wav, bin: v.bin, model: whisperModel(), vad: vadModel(), vadWhere: MODEL_DIR(), lang, threads: whisperThreads(), prompt, timeout, log };
}
// THE TIMEOUT GROWS WITH THE UTTERANCE. A flat 60 s was the whole budget for a body the
// server accepts up to two minutes of (HEAR_BODY_CAP): whisper encodes every started
// 30-second window, so on a CPU-only machine a long thought was killed mid-transcript and
// answered 502 for something it would have finished. A minute, plus a second per second of
// audio (16 kHz 16-bit mono is 32000 bytes a second).
export const hearTimeout = (wav) => 60000 + Math.round(Math.max(0, ((wav && wav.length) || 0) - 44) / 32);
const words = (r) => (r.error ? { error: r.error } : { text: r.text });
const LANG = () => process.env.CLAUDE_FLEET_WHISPER_LANG || 'en';
export function transcribe(wav, { prompt = '', lang = LANG(), timeout = hearTimeout(wav), log = stderrLog } = {}) {
  const o = hearing(wav, prompt, lang, timeout, log);
  return o.error ? o : words(T.transcribeSync(o));
}
export async function transcribeAsync(wav, { prompt = '', lang = LANG(), timeout = hearTimeout(wav), log = stderrLog } = {}) {
  let o;
  try { o = hearing(wav, prompt, lang, timeout, log); } catch (e) { return { error: e.message }; }
  if (o.error) return o;
  try { return words(await T.transcribe(o)); } catch (e) { return { error: e.message }; }
}
