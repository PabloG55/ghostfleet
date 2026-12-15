// lib/know-recall.mjs — the owner's words, matched against the fleet's memory, for a lead's turn.
//
// THE FAILURE THIS IS FOR. A lead compacted a hundred times over kept "run the 80 items" and lost
// the reason, then recommended cancelling work it had planned itself, while `fleet-know find
// <word>` would have returned the reason in one call. Nothing made it look: a briefing is read at
// the start and after a compaction, and fleet_know is read when a lead thinks to ask. So the owner's
// own message is the question. Each one a lead receives is searched here, and the few best matches
// ride into that turn's context. It does not depend on the lead remembering anything, so it
// survives a compaction.
//
// SEARCHED THE WAY `find` SEARCHES (lib/know.mjs): the raw events, not the graph, case-insensitive
// words (matched where a word starts, not inside one: see `occurs`), every profile's log on this machine and what paired machines sent, locally, and no model
// call. Two differences, both because the query is a sentence and not a word someone chose:
//   - Not every word has to match. A sentence of twelve words matches nothing whole. Each word is
//     weighted by how rare it is in the log, so "renewals" counts for more than "read", and a line
//     has to match two of the owner's words (one, when only one is in the log at all), at least
//     one of them a rare one and at least one of them a word: a number alone ("80") is in a
//     worker's name, a PR, a count, and says nothing by itself.
//   - Only what somebody said or meant is searched: the text of a decision, a rule, a fact, a
//     brief, its why, an ack, a turn's last words, a ledger item. A session starting on a branch
//     whose name has the word in it is not a match.
// WHAT NO LONGER HOLDS IS NOT RETURNED: a decision a later one supersedes, a rule superseded or
// closed, a fact whose key has a newer value or was turned off. The fold in lib/know.mjs decides
// that, and building its graph is more than the hook's second allows, so the same decisions are
// collected in the scan itself (`note`, `holds`).
// Ranked by kind as well as by words: the owner's decision before a worker's passing mention.
// NOT THE OWNER'S OWN WORDS BACK. What the prompt quotes is skipped (`quoter`), the lead's own
// project counts for more only in what it decided, a session gives one row and a project two, the
// floor is set by the first row shown and not by the best match, and what was only said ages
// (`fresh`). Each of those is one way a lead's own lines, pasted back to it, once took every row
// and hid another project's newer outcome. The lead's own turns stay searchable: the reason it was
// told once, long since compacted away, is the case this file exists for.
//
// PRIVACY IS find's: one decision per row, lib/know.mjs's `reach`, made for the lead this recall
// is for. A plain row reaches every project of its profile, private or not; a sensitive one (what
// it says: lib/know-sensitive.mjs, or a `fleet-know mark`) only its own project's, marked, with the
// note the briefing carries, and elsewhere leaves a count behind ("N private rows in <project> —
// ask its lead"); a sealed project and another account give nothing, not even the count. A lead
// on any other agent (codex, opencode…) gets only what ghostfleet would hand a vendor anyway.
// The sensitivity is decided after the scan, because a correction can come later in the log than
// what it corrects; the cheap half (setting, seal, account) is decided in it.
//
// BOUNDED TWICE. At most RECALL_ROWS rows, each clipped, under RECALL_CAP characters in all, cut by
// whole rows. And the hook holds the whole call to a budget from outside (hooks/fleet-event.sh), so
// a log too big to read in time costs the lead nothing but the recall.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as K from './know.mjs';
import { authorityOf } from './know.mjs';
import { textOf as sensitiveText } from './know-sensitive.mjs';
import { scope as meaningScope, sideOf, callerProfile, admits } from './know-semantic.mjs';

export const RECALL_CAP = 1200;
export const RECALL_ROWS = 4;
const PER_PROJECT = 2;
// How far down the ranking the rows are looked for. Each look reads one line from the log, so this
// bounds what a prompt that quotes a hundred lines can cost; it is far past where the floor stops.
const WALK = 400;
const ROW_TEXT = 220;
const MAX_TERMS = 24;
// From this many words, a line's trigrams are taken once and every word is sieved by them (search).
const SIEVE_TERMS = 12;
// BY MEANING (lib/know-warm.mjs). What the warm process is asked for: each question's best
// MEANING_TOP events at or above MEANING_ASK. Every reader then sets its own bar on top of that:
// the recall below, the look-first check higher (lib/know-who.mjs). The values are measured, on
// the real log replayed message by message (docs/MEMORY.md, "Warm model").
export const MEANING_TOP = 64;
export const MEANING_ASK = 0.3;
// The recall: a row found by its words whose meaning scores under WORD_GATE is not shown; that is
// the failure that started this: the owner said "memoria" meaning the fleet's memory, and every row
// was about a container's RAM. A row found by meaning alone is shown from RECALL_MEANT, and only one
// a project RECORDED (MEANT_KINDS). Measured on 63 of the owner's prompts, replayed on a copy of a
// real log cut at each one: the gate took 48 word rows out of 25 prompts, about 45 of them a single
// shared word about something else, and the three arguable ones scored 0.25 to 0.29; at 0.35 it
// took 80, rows the owner would have wanted among them. Of 143 rows meaning alone put at 0.45 or
// more, 114 were what someone SAID (the owner's prompts elsewhere, a lead's last words), nearly all
// the same chatter in other words; of the RECORDED ones, the two at 0.5 or more were both the
// owner's own earlier instruction on the very job he was asking about, and every one below was not.
export const RECALL_MEANT = 0.5;
export const WORD_GATE = 0.3;
const MEANT_KINDS = new Set(['decision', 'rule', 'fact', 'purpose', 'request.state', 'project.about']);
// How many of the word rows, from the top, are asked for their meaning score: past where the floor
// stops on any real prompt, and one round trip whatever the number.
const GATE_WALK = 64;
// RARE grows with the log, but slower than it: a topic is talked about in a few dozen lines
// whatever the log's size, while a word of the fleet's own vocabulary ("suite", "branch") is in a
// fixed share of every line. So the bound is the square root, with a floor for a young log.
const rareCap = (n) => Math.max(8, 2 * Math.sqrt(n));
// On a log this long, a word that has already proved common stops letting its lines through to the
// parse on its own (see `keep` below). Under it, every line that holds a word is parsed: cheap.
const ADAPT_LINES = 20000;
const scanLog = (file, visit, keep) => K.scanLog(file, 0, visit, keep);
// The lines that say what no longer holds, kept whatever the owner's words are (a line is a
// candidate only when it holds a word, and the line that REPLACES one rarely holds the same words):
// a decision or a rule naming one it supersedes, a rule accepted or closed, a fact (a newer value,
// or the key turned off). A handful in a log of hundreds of thousands, so the scan does not slow.
const HOLDS = /"supersedes":"|"kind":"rule|"kind":"fact"|"kind":"privacy\.mark"/;

// ── whose words these are ────────────────────────────────────────────────────
// Every delivery the fleet makes into a session (bin/fleet-send's three paths, bin/fleet-schedule's
// paste) leaves a mark first: <fleet dir>/<sock>.<session>.from/<ms>.<digest>.<kind>. The kind is
// the handoff's (brief, nudge, owner, explain), and `owner` is a sender that authenticated the
// owner's words: the phone, Telegram, a `fleet-send --owner`. A prompt whose words match a mark was
// delivered, and is the owner's only when the mark says so. A prompt with no mark was typed into
// the session. Matched by digest and not by time, because a queued delivery can arrive minutes
// after it was sent; taken when matched, so a second identical delivery has a mark of its own.
export const FROM_KINDS = ['brief', 'nudge', 'owner', 'explain'];
const KEEP_MARK_MS = 24 * 3600e3;
// A mark this fresh whose words did not match is a delivery whose text changed on the way in. The
// prompt is then not called the owner's: the cost of that is one turn with no recall, and the cost
// of the other reading is a lead told that a fleet message was the owner speaking.
const FRESH_MARK_MS = 30e3;
export const fromDir = (fleetDir, sock, session) => path.join(fleetDir, `${sock}.${session}.from`);
// The digest both sides compute. Whitespace is folded and the ends trimmed by ONE space each, which
// is exactly what bin/fleet-send's `tr -s` and two parameter expansions do, so a paste whose line
// endings or trailing newline changed on the way still matches.
export const normalized = (t) => String(t ?? '').replace(/[ \t\r\n]+/g, ' ').replace(/^ /, '').replace(/ $/, '');
export const digest12 = (t) => crypto.createHash('sha256').update(normalized(t)).digest('hex').slice(0, 12);
// The fleet's own words, and Claude Code's: every relay, nudge and agent preamble starts with
// [fleet], an injected turn with `<`, and a slash command is not a sentence anybody meant to search.
const MACHINE = /^(\[fleet\]|<|\/)/;
const TELEGRAM = /^\[telegram\]\s*/i;
// THE QUEUED-WORK LABEL fleet-send puts in front of a send that joins a busy codex turn (bin/fleet-send
// _lbl): the fleet's one line, a blank line, then the sender's words, after a `[telegram] ` if there
// was one. Whose words those are is the mark's to say; what they ask is the part under the label.
const JOIN_LABEL = /^(\[telegram\] )?\[fleet\] This message arrived while you were still working[^\n]*\n[ \t]*\n/;
export const unlabelled = (prompt) => String(prompt ?? '').trimStart().replace(JOIN_LABEL, '$1');

export function whoSent({ prompt, fleetDir, sock, session, now = Date.now() }) {
  const s = String(prompt ?? '').trimStart();
  if (!s.trim()) return { who: 'none', why: 'no words' };
  // The mark first, the prefix after it: a delivery the fleet labelled is still whoever sent it.
  // The owner's words joining a busy codex turn arrive under `[fleet] This message arrived…`, and
  // read by the prefix alone they were the fleet's, with their owner mark left lying for the
  // next typed prompt to be mistaken by (a fresh mark that matches nothing reads as the fleet).
  const dir = sock && session ? fromDir(fleetDir, sock, session) : '';
  let names = [];
  if (dir) { try { names = fs.readdirSync(dir); } catch {} }
  const dig = names.length ? digest12(s) : '';
  let hit = null, fresh = false;
  for (const n of names) {
    const m = /^(\d+)\.([0-9a-f]{12})\.([a-z]+)$/.exec(n);
    if (!m) continue;
    const ms = Number(m[1]), age = now - ms;
    if (age > KEEP_MARK_MS) { try { fs.unlinkSync(path.join(dir, n)); } catch {} continue; }
    if (m[2] === dig) { if (!hit || ms < hit.ms) hit = { n, ms, kind: m[3] }; }
    else if (age < FRESH_MARK_MS) fresh = true;
  }
  if (hit) {
    try { fs.unlinkSync(path.join(dir, hit.n)); } catch {}
    return hit.kind === 'owner' ? { who: 'owner', why: 'delivered as the owner\'s' } : { who: 'fleet', why: `delivered by the fleet (${hit.kind})` };
  }
  if (MACHINE.test(s)) return { who: 'fleet', why: 'the fleet\'s own prefix' };
  if (TELEGRAM.test(s)) return { who: 'owner', why: 'telegram' };
  if (fresh) return { who: 'fleet', why: 'a delivery landed just now and its words did not match' };
  return { who: 'owner', why: 'typed' };
}

// ── the owner's words, as search terms ──────────────────────────────────────
// English and Spanish, because the owner writes in both, and the words a message to a lead is made
// of whatever it is about ("can you", "please", "check"). A word under three letters says nothing,
// unless it is a number of two digits or more: "the 80 renewals" is the kind of sentence this is for.
const STOP = new Set(`
a about above after again against all also am an and any are aren as at be because been before being below between both
but by can cannot could did didn do does doesn doing don done down during each else even ever every few for from
further get gets getting got had has hasn have haven having he her here hers herself him himself his how i if in into
is isn it its itself just let lets like make me more most much must my myself no nor not now of off on once only or
other our ours ourselves out over own same she should so some still such than that the their theirs them themselves
then there these they this those through to too under until up upon very was wasn we were weren what when where which
while who whom why will with would you your yours yourself yourselves yes yeah yep okay ok sure thanks thank please pls
per via etc hey hi hello go going gonna want wanted wants need needs needed think thought know knew look looks see seen tell told
say said ask asked work working thing things stuff way one two also really right well back again maybe already
check checked keep let's lets whats what's it's that's there's i'm i've i'd you're we're they're can't won't don't
el la los las un una unos unas de del al a ante bajo con contra desde en entre hacia hasta para por segun sin sobre tras
y e o u ni que qué como cómo cuando cuándo donde dónde quien quién cual cuál porque por qué es son era fue ser estar
está están estoy estamos esta este esto estos estas ese esa eso esos esas lo le les se me te nos mi mis tu tus su sus
ya no si sí muy más mas pero también tambien hay haz has hace hacer puedes puede pueden quiero quieres favor gracias
bueno vale dale ok listo entonces ahora aquí aqui ahi allí alli todo todos toda todas algo nada eso
bro bros bruh dude man pls plz omg lol smth sth idk btw tho cuz gonna wanna gotta dont good
pues pue ya q xq pq tmb tb solo sólo asi así mira mismo mismos bien mejor vez cosa cosas creo sea dile dime tengo tenemos
tiene tienen dice dijo cree podemos paso hola aun aún uno dos igual otro otra otros haga debe
`.split(/\s+/).filter(Boolean));
// A light stem, so "renewals" finds "renewal" and "cancelling" finds "cancelled". A stem is a
// prefix, so it matches at the START of a word ("merg" finds "merged" and "merge"); a word that was
// not stemmed matches itself, with an inflection at most (see `matcher`). Never below four letters.
const stem = (w) => {
  if (w.length > 6 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};
export function terms(prompt) {
  const s = String(prompt ?? '').replace(TELEGRAM, '').toLowerCase();
  const out = [];
  for (const raw of s.split(/[^\p{L}\p{N}']+/u)) {
    const w = raw.replace(/^'+|'+$/g, '');
    if (!w || STOP.has(w)) continue;
    const num = /^\d+$/.test(w);
    if (num ? w.length < 2 : w.length < 3) continue;
    const base = num ? w : w.replace(/'s$/, '');
    const t = num ? w : stem(base);
    if (t.length < (num ? 2 : 3) || STOP.has(t) || out.some(x => x.t === t)) continue;
    // `pre`: the word was cut down to a stem, so it is a prefix and not the whole word.
    out.push({ t, num, ...(t !== base ? { pre: true } : {}) });
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

// ── what in an event is searched ─────────────────────────────────────────────
// What somebody said or meant, by field; and how much a match there is worth, by kind. A decision
// or a rule is what a lead is not to contradict; a brief and its why are the reason work exists;
// a turn's last words are where a reason is most often said once and never again, and also where
// most of the noise is.
const TEXT_FIELDS = ['text', 'why', 'task', 'understood', 'decisions', 'said', 'note', 'reason', 'proof', 'quote', 'key', 'value', 'title'];
// A ledger close is searched only when it carries its proof (`request.state` with `proof`): that is
// where "done" is written down, usually in another session than the one that asked, and the ask
// alone, still open in the log, reads as pending to a lead that never saw the close.
const KIND_WEIGHT = {
  decision: 3, rule: 3, purpose: 3, spawn: 2.5, fact: 2, ack: 2, 'project.about': 2, 'request.state': 2,
  'request.open': 1.5, prompt: 1.5, 'need-you': 1, retire: 1, 'turn.end': 1,
};
// WHAT SOMEBODY DECIDED, against what was said in passing. The lead's own project counts for more
// only in what was decided: its chatter (a turn's last words, a prompt, a ledger line) is the lead's
// own echo, and boosting it is what let a lead's yesterday outrank another project's outcome. And
// only chatter ages: a decision, a rule or a fact holds until something replaces it, which the
// scan already reads (`holds`), so its age says nothing about whether it is still true.
const OWN_KINDS = new Set(['decision', 'rule', 'fact', 'purpose']);
const DURABLE = new Set(['decision', 'rule', 'fact']);
const HALF_LIFE = 30 * 86400e3;
// Half of the weight ages away, with a 30-day half-life, and half never does: a reason said once in
// a message months ago is still the thing this exists for, and it must still beat silence.
const fresh = (kind, age) => (DURABLE.has(kind) ? 1 : 0.5 + 0.5 * Math.pow(2, -Math.max(0, age) / HALF_LIFE));
const REQUEST_AUTHORITY = { user: 'owner', fleet: 'lead', promise: 'worker' };
const textOf = (e) => {
  const f = e.f || {};
  const parts = [];
  for (const k of TEXT_FIELDS) if (typeof f[k] === 'string' && f[k]) parts.push(f[k]);
  return parts;
};
const closes_ = (e) => e.kind === 'request.state' && !!(e.f && typeof e.f.proof === 'string' && e.f.proof.trim());

// ── what the owner's words QUOTE ─────────────────────────────────────────────
// THE FAILURE: the owner wrote to a lead quoting three of its own lines from the day before. Every
// quoted word matched those lines, so the lead's own stale turns took every row and set the floor,
// and another project's newer outcome, which shared fewer of the words, was not shown. A line the
// owner pastes back is what the owner is answering, not something forgotten.
//   So an event the prompt quotes is skipped, at any age and from any session: one that shares a
// run of QUOTE_RUN words in a row with the prompt, or one at least QUOTE_RUN words long of which at
// least half the five-word shingles are in it (a near copy, a word dropped or changed, has no long
// run left to find). Measured on a month of the owner's prompts to leads: every shared run of eight
// words or more was a copy (the owner's own earlier message, a ledger line made from it, a lead's sentence,
// a pasted path or URL), while runs of five to seven were as often ordinary phrasing two people
// both use. Which is why a line shorter than eight words is never a quote, even inside the prompt
// whole: "workers never push to staging" asked back as a question is a question about the rule.
//   A ledger close is judged by its proof, not by the ask it repeats: the owner asking again in the
// first message's words is the case where the close is the answer.
const QUOTE_RUN = 8;
const SHINGLE = 5;
const QUOTE_SHARE = 0.5;
const wordsOf = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const grams = (w, k) => { const s = new Set(); for (let i = 0; i + k <= w.length; i++) s.add(w.slice(i, i + k).join(' ')); return s; };
export function quoter(prompt) {
  const p = wordsOf(prompt);
  if (p.length < SHINGLE) return () => false;
  const runs = grams(p, QUOTE_RUN), shingles = grams(p, SHINGLE);
  return (text) => {
    const t = wordsOf(text);
    let n = 0, m = 0;
    for (let i = 0; i + SHINGLE <= t.length; i++) {
      if (i + QUOTE_RUN <= t.length && runs.has(t.slice(i, i + QUOTE_RUN).join(' '))) return true;
      m++;
      if (shingles.has(t.slice(i, i + SHINGLE).join(' '))) n++;
    }
    return t.length >= QUOTE_RUN && n / m >= QUOTE_SHARE;
  };
}
const ownWords = (e) => (closes_(e) ? [e.f.proof] : textOf(e));

// A term matches at the START of a word and not anywhere inside one. Substring matching, which is
// what `find` does for a word somebody chose, let a sentence's filler through: "bro" is in "browser"
// and "broken", "open" is in "opencode", and two such words plus one real one passed the two-word
// bar for lines about none of it. So:
//   - a word of three letters or fewer is a whole word ("pr", "api", "bro");
//   - a longer word that was not stemmed is that word, or it with an inflection ("open" finds
//     "opened" and "opening", never "opencode");
//   - a stem is a prefix ("merg" finds "merged" and "merge", which is why it was cut);
//   - a number is a whole number: "80" must not match "1980", or a commit hash.
const WORDCH = /[\p{L}\p{N}]/u;
const INFLECT = ['', 's', 'es', 'd', 'ed', 'ing'];
const wordAt = (hay, i) => i >= 0 && i < hay.length && WORDCH.test(hay[i]);
export function occurs(hay, { t, num, pre }) {
  for (let i = hay.indexOf(t); i >= 0; i = hay.indexOf(t, i + 1)) {
    if (wordAt(hay, i - 1)) continue;
    const end = i + t.length;
    if (num || t.length <= 3) { if (!wordAt(hay, end)) return true; continue; }
    if (pre) return true;
    for (const x of INFLECT) if (hay.startsWith(x, end) && !wordAt(hay, end + x.length)) return true;
  }
  return false;
}
const matcher = (term) => (hay) => occurs(hay, term);

// Every log this machine holds, as find reads them: each profile's own, and each paired machine's
// cache beside it. A tombstone is scoped to its own file.
function logs(env) {
  const out = [];
  for (const d of K.allFleetDirs(env)) {
    const profile = K.profileOf(d, env);
    out.push({ file: path.join(d, K.LOG), machine: '', profile });
    let names = [];
    try { names = fs.readdirSync(path.join(d, K.PEERS_DIR)); } catch {}
    for (const n of names) if (n.endsWith('.jsonl')) out.push({ file: path.join(d, K.PEERS_DIR, n), machine: n.slice(0, -'.jsonl'.length), profile });
  }
  return out;
}


const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const t = flat(s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
// The part of a long text around the rarest word it matched, as find's snippet does around the first.
function around(s, word, n) {
  const t = flat(s);
  if (t.length <= n) return t;
  const i = word ? t.toLowerCase().indexOf(word) : -1;
  if (i < n - 30) return clip(t, n);
  const from = Math.min(i - Math.floor(n / 3), t.length - (n - 1));
  const end = from + n - 2;
  return `…${t.slice(from, end)}${end < t.length ? '…' : ''}`;
}
const actor = (e) => (e.kind === 'request.open' ? REQUEST_AUTHORITY[e.f && e.f.source] || K.authorityOf(e) : K.authorityOf(e));
// One event as one line: what it said, with the why beside it when it carries one.
function render(e, word) {
  const f = e.f || {};
  const who = e.src && e.src.slot ? e.src.slot : '';
  const w = (x) => (x ? ` — why: ${x}` : '');
  switch (e.kind) {
    case 'decision': case 'rule': return `${around(f.text, word, ROW_TEXT - 60)}${w(clip(f.why, 80))}`;
    case 'spawn': return `${f.worker || '?'} was briefed: ${around(f.task, word, ROW_TEXT - 70)}${w(clip(f.why, 90))}`;
    case 'purpose': return `${f.worker || '?'}: the work is for ${clip(f.why, ROW_TEXT - 30)}`;
    case 'ack': return `${f.worker || who || '?'} understood: ${around(f.understood || f.decisions, word, ROW_TEXT - 30)}`;
    case 'fact': return `${clip(f.key, 40)} = ${around(f.value, word, ROW_TEXT - 50)}`;
    case 'prompt': return `${who ? `to ${who}: ` : ''}${around(f.text, word, ROW_TEXT - 20)}`;
    case 'turn.end': return `${who || 'a session'} said: ${around(f.said, word, ROW_TEXT - 20)}`;
    case 'request.state': return `${f.state || 'closed'}: ${around(f.text, word, ROW_TEXT - 100)} — proof: ${clip(f.proof, 80)}`;
    default: {
      const k = TEXT_FIELDS.find(x => typeof f[x] === 'string' && f[x] && (!word || f[x].toLowerCase().includes(word))) || TEXT_FIELDS.find(x => typeof f[x] === 'string' && f[x]);
      return `${who ? `${who}: ` : ''}${around(f[k], word, ROW_TEXT - 20)}`;
    }
  }
}

const authOf = (e) => (e.kind === 'rule' ? K.writerAuthority(e) : K.authorityOf(e, e.f && (e.f.source || (e.f.inferred ? 'inferred' : e.kind === 'decision' ? 'stated' : undefined))));
// Which fact event is the one standing for each key, as foldFact decides: a newer value replaces
// the old, a lower authority cannot replace a higher one's, and `off` turns the key off (nothing
// stands). Returns key -> the id that holds, absent when the key is off.
const factGroup = (e) => (e.f.scope === 'machine' ? `machine:${e.machine}|${e.f.key}` : `${e.project}|${e.f.key}`);
function holdingFacts(list, gone) {
  const st = new Map();
  list.sort((a, b) => a.e.t - b.e.t);
  for (const { e, file } of list) {
    if (gone.has(`${file}\0${e.id}`)) continue;
    const f = e.f || {}, by = K.writerAuthority(e);
    const k = factGroup(e);
    const n = st.get(k);
    if (n && n.on && by !== K.OBSERVED && !K.outranks(by, n.by)) continue;
    st.set(k, { by, on: !f.off, id: e.id });
  }
  const out = new Map();
  for (const [k, n] of st) if (n.on) out.set(k, n.id);
  return out;
}
// Does this candidate still stand? A decision a later one of the same project supersedes does not,
// nor a rule superseded by an accepted (or trusted) one or closed by somebody who outranks it, nor
// a fact whose key has a newer value or was turned off. The authority checks are the fold's.
function holds(c, { supersedes, closes, accepted, holding }) {
  if (c.kind === 'decision') {
    return !(supersedes.get(c.id) || []).some(x => x.kind === 'decision' && x.project === c.project && K.outranks(x.by, c.auth));
  }
  if (c.kind === 'rule') {
    const sup = (supersedes.get(c.id) || []).some(x => x.kind === 'rule' && x.profile === c.profile && K.outranks(x.by, c.auth) && (K.TRUSTED.includes(x.by) || accepted.has(`${x.profile}\0${x.id}`)));
    const closed = (closes.get(c.id) || []).some(x => x.profile === c.profile && K.outranks(x.by, c.auth));
    return !sup && !closed;
  }
  if (c.kind === 'fact') return c.fk === undefined || holding.get(c.fk) === c.id;
  return true;
}

// ── THE SCAN, shared by every question asked at once ─────────────────────────
// One pass over every log for the words of one or more questions: the recall asks one (the owner's
// message), `who` and the look-first check (lib/know-who.mjs) ask one per line of a lead's message
// that asks the owner something, and a log read once per line would spend the hook's second several
// times over. A word's weight does not depend on which question holds it: a line holding a word that
// is not common is parsed whichever question asked for it, and a common word's count is the raw one
// either way, so each question ranks exactly as it would have alone.
//   Returns `rank(i)`: the i-th question's candidates, scored, through this reader's lens, as
// `{ scored, held }` (withheld rows apart, for the count), or `{ why }` when there are none.
// `reader` is who is asking, when it is not the session `sock` names (the owner at his terminal);
// `select` narrows each question's words, so several questions fit one scan's budget; `solo` names
// the words of a question that may stand alone in a row (the recall wants two of them, see `need`).
// Each row carries `mt`, the question's words it matched (by index), for a reader that weighs them.
// `agent` is the reader's agent: claude (or empty) is shown private memory marked; anything else is
// shown none. `session` and `now` keep the asker's own message, which a writer may already have
// recorded, from coming back as its own best match.
export function search({ prompts, fleetDir, sock = '', session = '', agent = 'claude', now = Date.now(), env = process.env, reader, select = (T) => T, solo = () => null, warm = null, top = MEANING_TOP } = {}) {
  // BY MEANING, when a warm process is listening (lib/know-warm.mjs): the questions go to it now,
  // before the scan, and its answer is collected after, so the two run at the same time. It answers
  // where the events are; what they say is read here, and goes through everything below.
  const asked = warm && !warm.cold ? warm.ask(prompts.map(p => String(p ?? '').replace(TELEGRAM, '')), { top, floor: MEANING_ASK }) : null;
  const Q = prompts.map(p => select(terms(unlabelled(p)), p));
  const SOLO = prompts.map(p => solo(p) || new Set());
  // The words of every question, once each: a word two questions share is counted once.
  const U = [], idx = Q.map(q => q.map(x => {
    let j = U.findIndex(u => u.t === x.t && !!u.num === !!x.num && !!u.pre === !!x.pre);
    if (j < 0) { j = U.length; U.push(x); }
    return j;
  }));
  const match = U.map(matcher);
  const said = new Set(prompts.map(p => normalized(String(p ?? '').replace(TELEGRAM, '')).toLowerCase()));
  const files = logs(env);
  const marked = new Map(), goneIds = new Set();
  const R = reader || K.readerOf(env, { sock, agent: agent || 'claude', fleetDir: fleetDir || K.fleetDirOf(env) });
  const lens = K.lensFor(R, { env, peers: files.filter(x => x.machine).map(x => x.machine), marks: marked });
  // THE CALLER'S SIDE (lib/know-semantic.mjs). The warm process answers every side it holds, a work
  // profile's beside the others' when the switch names it, and decides nothing: every row it names,
  // and every score it gives, is taken only when the row is on this caller's side. Words keep their
  // own rules, share-with included; meaning keeps a work profile to its own sessions, and them to it.
  const side = asked ? sideOf(callerProfile(R, env, fleetDir), meaningScope(env)) : '';
  const reachOf = (e, machine, sensitive) => lens.see({ profile: e.profile, machine, local: !machine, project: e.project, sock: e.src && e.src.sock, priv: e.priv, seal: e.seal, sensitive });
  const df = new Array(U.length).fill(0);
  const cands = [], gone = new Set(), seen = new Set();
  let N = 0;
  // What no longer holds, as lib/know.mjs's fold decides it, collected in the same pass instead of
  // folding the log into a graph (which is the cost the hook's second cannot spare). See `note`.
  const supersedes = new Map(), closes = new Map(), accepted = new Set(), factEvents = [], marks = new Map();
  // The ledger items a close with its proof has answered: the close stands for them (see below).
  const answered = new Set();
  const note = (e, file) => {
    const f = e.f || {};
    if (e.kind === 'decision' && f.supersedes) {
      const by = authorityOf(e);
      const l = supersedes.get(f.supersedes) || []; l.push({ kind: 'decision', by, project: e.project }); supersedes.set(f.supersedes, l);
    } else if (e.kind === 'rule') {
      if (f.supersedes) { const l = supersedes.get(f.supersedes) || []; l.push({ kind: 'rule', id: e.id, by: K.writerAuthority(e), profile: e.profile }); supersedes.set(f.supersedes, l); }
    } else if (e.kind === 'rule.accept') {
      if (K.TRUSTED.includes(K.writerAuthority(e)) && f.target) accepted.add(`${e.profile}\0${f.target}`);
    } else if (e.kind === 'rule.close') {
      if (f.target) { const l = closes.get(f.target) || []; l.push({ by: K.writerAuthority(e), profile: e.profile }); closes.set(f.target, l); }
    } else if (e.kind === 'fact' && f.key) factEvents.push({ e, file });
    else if (closes_(e) && f.req) answered.add(`${e.profile}\0${f.req}`);
  };
  // A candidate, or null: the same tests for a line found by its words and one found by meaning.
  const admit = (e, file, machine, off, len, parts, m, fileProfile) => {
    // The asker's message itself, already written down by the ledger or the hook a moment ago.
    if (parts.some(p => said.has(normalized(p).toLowerCase()))) return null;
    if (session && e.src && e.src.session === session && e.t >= now - 120e3) return null;
    // What this lead may never read, whatever the row says, goes now; whether it says something
    // sensitive is asked after the scan, with every correction in hand.
    if (reachOf(e, machine, false) === 'hide') return null;
    return { id: e.id, file, fileProfile, off, len, machine, t: e.t, kind: e.kind, m, project: e.project, profile: e.profile, auth: authOf(e), fk: e.kind === 'fact' && e.f && e.f.key ? factGroup(e) : undefined, own: !!(sock && e.src && e.src.sock === sock), session: (e.src && e.src.session) || '', req: e.kind === 'request.open' && e.f && e.f.req ? e.f.req : undefined,
      e: { profile: e.profile, project: e.project, src: e.src, priv: e.priv, seal: e.seal }, text: sensitiveText(e) };
  };
  let bytes = 0;
  if (U.length) for (const x of files) { try { bytes += fs.statSync(x.file).size; } catch {} }
  // COMMON, decided on the way through. Parsing is the cost, and a word like "api" is in most lines
  // of a long log, so a query that holds one parsed nearly all of it: 1.3s on 200k events against
  // 0.5s for a query of rare words. A word whose raw count has passed four times the rare bound
  // for the log's estimated length is common, and its lines are parsed only when a rarer word asks
  // for them. It is then never rare, and its count is the raw one, which is the larger.
  const raw = new Array(U.length).fill(0), common = new Array(U.length).fill(false);
  let seenBytes = 0;
  // A TRIGRAM SIEVE in front of the substring test, when there are enough words for it to pay. Each
  // substring test reads the line, and several questions asked at once are a hundred words: 13ms a
  // word on a 34k-event log, measured. A word can only be in a line whose trigrams hold all of the
  // word's, and a hash collision only lets a line through to the same tests as before, so the
  // answer is unchanged and only its cost is: one pass over the line, then a few lookups a word.
  const SIEVE = U.length >= SIEVE_TERMS;
  const tri = (t, k) => ((t.charCodeAt(k) * 961) + (t.charCodeAt(k + 1) * 31) + t.charCodeAt(k + 2)) & 0xffff;
  const UT = U.map(x => { const h = []; for (let k = 0; k + 2 < x.t.length; k++) h.push(tri(x.t, k)); return h; });
  const seenTri = SIEVE ? new Uint32Array(65536) : null;
  let gen = 0;
  if (U.length) for (const { file, machine, profile: fileProfile } of files) {
    // A substring test on the raw line before anything is decoded. A key name is in every line, so
    // it can let through a line the parse then finds has none of the words; it can never keep out
    // one that has them, because no term holds a quote, a backslash or a space.
    const keep = (buf) => {
      N++; seenBytes += buf.length + 1;
      const s = buf.toString('utf8').toLowerCase();
      if (s.includes(`"${K.FORGET}"`) || HOLDS.test(s)) return true;
      const est = N >= 500 ? bytes / (seenBytes / N) : 0;
      let pass = false;
      if (SIEVE) {
        if (++gen === 0xffffffff) { seenTri.fill(0); gen = 1; }
        for (let k = 0; k + 2 < s.length; k++) seenTri[tri(s, k)] = gen;
      }
      for (let i = 0; i < U.length; i++) {
        if (SIEVE && UT[i].some(h => seenTri[h] !== gen)) continue;
        if (!s.includes(U[i].t) || !occurs(s, U[i])) continue;
        raw[i]++;
        if (common[i]) continue;
        if (est >= ADAPT_LINES && raw[i] > 4 * rareCap(est)) common[i] = true;
        else pass = true;
      }
      return pass;
    };
    scanLog(file, (e, off, len) => {
      if (e.kind === K.FORGET) { if (e.f && e.f.target) { gone.add(`${file}\0${e.f.target}`); goneIds.add(e.f.target); } return; }
      if (K.TELEMETRY.has(e.kind)) return;
      if (e.kind === K.MARK) { if (!machine) K.noteMark(marks, e); return; }
      note(e, file);
      if (!(e.kind in KIND_WEIGHT) || seen.has(e.id)) return;
      if (e.kind === 'request.state' && !closes_(e)) return;
      const parts = textOf(e);
      if (!parts.length) return;
      const hay = `${parts.join(' \u0001 ')} \u0001 ${e.src && e.src.slot ? e.src.slot : ''} ${(e.f && e.f.worker) || ''}`.toLowerCase();
      // The lead's own earlier messages are the query's echo, not the log's vocabulary: an owner who
      // has asked about the renewals ten times has not made "renewals" a common word. They are
      // still searched (a reason said once in a message long compacted away is the one wanted);
      // they only do not count towards how common a word is. Nor does a ledger close: it repeats
      // the ask it closes, which has counted already, and counted twice the words of every ask
      // that was ever finished turned rare words common (on the real log, one prompt's whole recall).
      const echo = (e.kind === 'prompt' && session && e.src && e.src.session === session) || e.kind === 'request.state';
      const m = [];
      for (let i = 0; i < U.length; i++) if (match[i](hay)) { m.push(i); if (!echo) df[i]++; }
      if (!m.length) return;
      seen.add(e.id);
      const c = admit(e, file, machine, off, len, parts, m, fileProfile);
      if (c) cands.push(c);
    }, keep);
  }
  for (const [target, mk] of marks) if (!goneIds.has(mk.id)) marked.set(target, mk.as);
  const holding = holdingFacts(factEvents, gone);
  // ── what the warm process found by meaning ──
  // Each question's events with their scores, read back from the logs this reader reads (a file it
  // does not read is not looked at), checked to be the event the warm process named (a log that was
  // rewritten since moved it), and put through the same tests as a line found by its words. An ask
  // still open in the ledger is not taken by meaning: whether a close has answered it is read in
  // the scan only from closes that share its words (`answered`), and by meaning it would come back
  // saying "open" about something done.
  const ans = asked ? asked.result() : null;
  const byFile = new Map(files.map(x => [x.file, x]));
  const meant = prompts.map(() => new Map());       // per question: id → score
  const mcands = new Map();                         // found by meaning only: id → candidate
  if (ans) {
    const io = openLines();
    const looked = new Set();
    // Each named line read once, here, whatever else found it: what it says it is and where it was
    // read are the side test's two halves. A line this reader does not read, or that is no longer
    // where the warm process saw it, is no row and no score.
    const sided = new Map();                        // id → the line, when it is on this side; else null
    const onSide = (id, fi, off, len) => {
      if (sided.has(id)) return sided.get(id);
      const src = byFile.get(ans.files[fi]);
      const e = src ? io.at({ file: src.file, off, len }) : null;
      const ok = e && e.id === id && admits(side, { profile: e.profile, file: src.profile, local: !src.machine }) ? { e, src } : null;
      sided.set(id, ok);
      return ok;
    };
    try {
      ans.r.forEach((r, qi) => {
        for (const [score, evs] of r.hits || []) for (const [id, fi, off, len] of evs) {
          if (meant[qi].has(id)) continue;
          const got = onSide(id, fi, off, len);
          if (!got) continue;
          meant[qi].set(id, score);
          if (seen.has(id) || looked.has(id)) continue;
          looked.add(id);
          const { e, src } = got;
          if (!(e.kind in KIND_WEIGHT) || e.kind === 'request.open') continue;
          if (e.kind === 'request.state' && !closes_(e)) continue;
          const parts = textOf(e);
          if (!parts.length) continue;
          const c = admit(e, src.file, src.machine, off, len, parts, [], src.profile);
          if (c) mcands.set(id, c);
        }
      });
    } finally { io.close(); }
  }
  // How much each word says: a word in most of the log says nothing; one in a handful says a lot.
  const dfOf = (j) => (common[j] ? Math.max(df[j], raw[j]) : df[j]);
  const idfOf = (j) => Math.log(1 + N / (1 + dfOf(j)));
  const rareOf = (j) => !common[j] && dfOf(j) > 0 && dfOf(j) <= rareCap(N);
  // Does this candidate still stand, and may it be shown: shown, marked, withheld, or not at all.
  const standing = (c) => !gone.has(`${c.file}\0${c.id}`) && holds(c, { supersedes, closes, accepted, holding })
    // An ask its close has answered is the close's to show: the two carry the same words, and the
    // ask alone says "open" about something done.
    && !(c.req !== undefined && answered.has(`${c.profile}\0${c.req}`));
  const lensed = (c) => reachOf(c.e, c.machine, lens.sensitive(c.text, [c.id]));
  // The rows found by meaning alone, for question qi: { scored, held }, best score first. `cos` is
  // the score; what it is worth beside a word row is the reader's to decide (recall, who).
  const byMeaning = (qi) => {
    const scored = [], held = [];
    for (const [id, cos] of meant[qi]) {
      const c = mcands.get(id);
      if (!c || !standing(c)) continue;
      const seen = lensed(c);
      if (seen === 'hide') continue;
      const row = { ...c, priv: seen === 'mark', score: cos, cos, word: '', hits: 0, rareHits: 0, mt: [], meaning: true };
      (seen === 'withhold' ? held : scored).push(row);
    }
    scored.sort((a, b) => b.cos - a.cos || b.t - a.t);
    held.sort((a, b) => b.cos - a.cos || b.t - a.t);
    return { scored, held };
  };
  const rank = (qi) => {
    const r = rankWords(qi);
    if (!ans) return r;
    const m = byMeaning(qi);
    for (const row of [...(r.scored || []), ...(r.held || [])]) if (meant[qi].has(row.id)) row.cos = meant[qi].get(row.id);
    if (r.why && !m.scored.length && !m.held.length) return r;
    return { scored: r.scored || [], held: r.held || [], ...(r.why ? { wordsWhy: r.why } : {}), meant: m };
  };
  // The scores of these word rows that the warm process's answer did not carry (it sends its best
  // few hundred), asked for in one round trip; set on each row as `cos`, or left unset when the
  // warm process does not answer in time or holds no vector for the row yet.
  // A row here is a word row (a candidate: its log's machine and profile) or a line on the map (its
  // project's entry, `e`, which says whether it is this machine's).
  const sideOk = (r) => (r.file !== undefined
    ? admits(side, { profile: r.profile, file: r.fileProfile, local: !r.machine })
    : !!r.e && admits(side, { profile: r.e.profile, file: r.e.profile, local: r.e.local === true }));
  const score = (qi, rows) => {
    if (!ans || !asked) return;
    const want = rows.filter(r => r.cos === undefined && sideOk(r));
    if (!want.length) return;
    const ids = prompts.map((_, k) => (k === qi ? want.map(r => r.id) : []));
    const s = asked.score(ids);
    if (!s || !Array.isArray(s[qi])) return;
    want.forEach((r, i) => { if (typeof s[qi][i] === 'number') r.cos = s[qi][i]; });
  };
  const rankWords = (qi) => {
    const q = Q[qi], ix = idx[qi];
    if (!q.length) return { why: 'no words to search' };
    const mine = cands.filter(c => ix.some(j => c.m.includes(j)));
    if (!mine.length) return { why: 'nothing matched' };
    const idf = ix.map(idfOf), rare = ix.map(rareOf);
    const present = ix.map(j => dfOf(j) > 0);
    if (!rare.filter(Boolean).length) return { why: 'only common words matched' };
    const need = Math.min(2, present.filter(Boolean).length);
    const scored = [], held = [];
    for (const c of mine) {
      if (!standing(c)) continue;
      let hits = 0, rareHits = 0, words = 0, s = 0, best = -1;
      const mt = [];
      for (let i = 0; i < q.length; i++) {
        if (!c.m.includes(ix[i])) continue;
        hits++; s += idf[i]; mt.push(i);
        if (rare[i]) rareHits++;
        if (!q[i].num) words++;
        if (best < 0 || idf[i] > idf[best]) best = i;
      }
      if ((hits < need && !(hits === 1 && SOLO[qi].has(q[mt[0]].t))) || !rareHits || !words) continue;
      // Now what it says: shown, shown marked, or withheld and only counted (see the header).
      const seen = lensed(c);
      if (seen === 'hide') continue;
      // Two of the rarer words beat one, whatever the rest: a line naming "renewals" and "billing"
      // is about the thing, and a line with "renewals" and four common words may not be. The lead's
      // own project counts for more in what it decided and in nothing else, and what was only said
      // gives way to what was said since (OWN_KINDS, `fresh`): every candidate shares a rare word
      // with the owner's, so between two about the same thing the newer ranks first.
      const own = c.own && OWN_KINDS.has(c.kind) ? 1.5 : 1;
      const row = { ...c, priv: seen === 'mark', score: s * KIND_WEIGHT[c.kind] * own * (rareHits >= 2 ? 1.5 : 1) * fresh(c.kind, now - c.t), word: q[best].t, hits, rareHits, mt };
      (seen === 'withhold' ? held : scored).push(row);
    }
    if (!scored.length && !held.length) return { why: 'no line matched enough of the words' };
    scored.sort((a, b) => b.score - a.score || b.t - a.t);
    return { scored, held };
  };
  // How much each of a question's words says, for a reader that matches them against text the
  // scan did not read (the map of who knows what): `df` lines hold it, of `N`.
  const info = (qi) => ({ N, terms: Q[qi].map((x, i) => ({ ...x, df: dfOf(idx[qi][i]), rare: rareOf(idx[qi][i]), common: common[idx[qi][i]] })) });
  return { rank, info, count: Q.length, score, meantOf: (qi) => meant[qi], warm: asked ? (ans ? 'answered' : 'unanswered') : warm ? (warm.cold ? 'cold' : 'off') : 'off', close: () => asked && asked.close() };
}

// The rows, in score order, by every rule below. `head` is what is printed above them, so the cap
// counts it; `quoted` says whether a line is one the asker's words quote; `at` reads an event back
// from where the scan saw it. `own` counts what the quotes skipped, for the answer's `why`.
function picker({ rows, cap, head, quoted, at, perProject = PER_PROJECT, keep = () => true }) {
  let skipped = 0;
  const pick = (list, own, room = cap) => {
    // THE FLOOR IS SET BY THE FIRST ROW SHOWN, after the quotes and the per-session and
    // per-project limits, never by the best match: a pasted line matches every word of the
    // prompt, and an echo that set the floor and was then skipped would still hold down
    // everything else.
    // DIVERSITY: one row per session and two per project, so one long-winded session, or one
    // project that talks about a thing all day, cannot fill the rows by saying it several times.
    const out = [], bySession = new Set(), byProject = new Map(), texts = new Set();
    let floor = -1, used = head.length, anyPrivate = false, walked = 0;
    for (const c of list) {
      if (out.length >= rows || walked++ >= WALK) break;
      // A row found by meaning stands on its own bar, set before it got here; the floor is the
      // word rows' (their scores are on another scale), and the list is word rows first.
      if (!c.meaning && c.score < floor) continue;
      const proj = `${c.profile}\0${c.project}\0${c.machine}`;
      if ((c.session && bySession.has(`${c.profile}\0${c.session}`)) || (byProject.get(proj) || 0) >= perProject) continue;
      if (!keep(c)) continue;
      const e = at(c);
      if (!e) continue;
      const body = render(e, c.word);
      // One thing said once: the words a prompt and the ledger item it opened both carry are one
      // row. Keyed on the event's own text, not on the rendered line, whose prefix differs by kind.
      const key = textOf(e).map(t => normalized(t).toLowerCase()).join('\u0001');
      if (!body || texts.has(key)) continue;
      if (ownWords(e).some(quoted)) { if (own) skipped++; continue; }
      const who = actor(e);
      const where = `${e.project || '-'}${c.machine ? `@${c.machine}` : ''}`;
      const line = `- ${new Date(e.t).toISOString().slice(0, 10)} ${e.id} [${e.kind}, ${who}, ${where}] ${body}${c.priv ? ' [private]' : ''}`;
      const note = c.priv && !anyPrivate ? 1 + K.PRIV_NOTE.length : 0;
      if (used + 1 + line.length + note > room) continue;
      used += 1 + line.length + note;
      if (note) anyPrivate = true;
      texts.add(key);
      if (floor < 0 && !c.meaning) floor = c.score * 0.35;
      if (c.session) bySession.add(`${c.profile}\0${c.session}`);
      byProject.set(proj, (byProject.get(proj) || 0) + 1);
      out.push({ c, e, line });
    }
    return { out, used, anyPrivate };
  };
  return { pick, skipped: () => skipped };
}
// Every event the rows read back, from the offset the scan saw it at, with one descriptor per file.
function reader() {
  const fds = new Map();
  const at = (c) => {
    try {
      if (!fds.has(c.file)) fds.set(c.file, fs.openSync(c.file, 'r'));
      const b = Buffer.allocUnsafe(c.len);
      fs.readSync(fds.get(c.file), b, 0, c.len, c.off);
      return JSON.parse(b.toString('utf8'));
    } catch { return null; }
  };
  return { at, close: () => { for (const fd of fds.values()) { try { fs.closeSync(fd); } catch {} } } };
}
// WHAT WAS WITHHELD is what would have been one of the rows: the same pick, with the withheld
// rows back among the rest, and counted by their project. Counted against every match above the
// floor instead, the line rode on 39% of a month of real answers while 10% had lost a row, and a
// line that is there four times in ten says nothing the fifth time. A shorter list of checks
// (the floor, a full answer's last row, the quotes, one per session) still left it on 26%: what
// a row would have been is decided by everything that decides a row, the floor the withheld row
// would itself have set included, so it is asked of the same code, byte cap and all. Counted
// with no cap, a withheld row that a higher row would have left no room for was counted anyway,
// in 67 answers of a month that had lost nothing, and a shown row made way for a line about it.
// Word rows by their score, then the rows found by meaning alone by theirs (see recall).
const byRank = (a, b) => (!!a.meaning - !!b.meaning) || b.score - a.score || b.t - a.t;
export function withheldBy(pick, scored, held) {
  const withheld = {};
  if (!held.length) return withheld;
  const back = new Set(held);
  const all = [...scored, ...held].sort(byRank);
  for (const { c } of pick(all, false).out) if (back.has(c)) withheld[c.project] = (withheld[c.project] || 0) + 1;
  return withheld;
}
export { picker, reader };
// The same, under a name search()'s `reader` (who is asking) does not shadow.
const openLines = () => reader();

// `agent` is the lead's agent: claude (or empty) is shown private memory marked; anything else is
// shown none. `session` and `now` keep the owner's own message, which a writer may already have
// recorded, from coming back as its own best match.
//   `warm` is lib/know-warm.mjs's client, or null: by words alone, as before it existed.
// BY MEANING the recall changes in two ways, and only when the warm process answers in time:
//   - a word row whose meaning scores under WORD_GATE goes (it shares a word, and is about
//     something else);
//   - rows found by meaning alone, from RECALL_MEANT, take the places the word rows leave, after
//     them: what a project recorded (MEANT_KINDS), and of the lead's own project only what it
//     decided (OWN_KINDS). Never chatter (a turn's last words, a prompt): by meaning, that is the
//     owner's message coming back to him in other words.
export function recall({ prompt, fleetDir, sock = '', session = '', agent = 'claude', now = Date.now(), env = process.env, cap = RECALL_CAP, rows = RECALL_ROWS, warm = null, meant: meantAt = RECALL_MEANT, gate = WORD_GATE } = {}) {
  if (!terms(unlabelled(prompt)).length) return { text: '', ids: [], why: 'no words to search' };
  const S = search({ prompts: [prompt], fleetDir, sock, session, agent, now, env, warm });
  let r;
  try {
    r = S.rank(0);
    if (r.meant) {
      S.score(0, r.scored.slice(0, GATE_WALK));
      S.score(0, r.held.slice(0, GATE_WALK));
      const off = (c) => c.cos !== undefined && c.cos < gate;
      const add = (l) => l.filter(c => c.cos >= meantAt && (c.own ? OWN_KINDS : MEANT_KINDS).has(c.kind));
      r = { scored: [...r.scored.filter(c => !off(c)), ...add(r.meant.scored)], held: [...r.held.filter(c => !off(c)), ...add(r.meant.held)], warm: true };
      if (!r.scored.length && !r.held.length) return { text: '', ids: [], why: 'nothing matched by words or by meaning', warm: S.warm };
    }
  } finally { S.close(); }
  if (r.why) return { text: '', ids: [], why: r.why, warm: S.warm };
  const { scored, held } = r;
  // THE FLOOR IS SET BY THE FIRST ROW SHOWN, after the quotes and the per-session and per-project
  // limits, never by the best match: a pasted line matches every word of the prompt, and an echo
  // that set the floor and was then skipped would still hold down everything else.
  const quoted = quoter(normalized(unlabelled(prompt).replace(TELEGRAM, '')));
  const head = `[fleet] From the fleet's memory, matched to the owner's words above — recorded events, not the owner speaking now. If one bears on what you are about to do, read it before acting (fleet-know find <word> for more):`;
  const io = reader();
  const P = picker({ rows, cap, head, quoted, at: io.at });
  let withheld = {};
  let got;
  try {
    got = P.pick(scored, true);
    if (held.length) {
      withheld = withheldBy(P.pick, scored, held);
      // ROOM FOR THE LINE. It is wanted most where a row was lost from a full answer, which is
      // where the rows shown had already spent the cap: replayed over a month, the count was made
      // and then did not fit in a fifth of the answers that had lost a row. So the rows are picked
      // again with its length set aside, and the lowest of them makes way.
      const need = K.withheldLines(withheld).reduce((n, l) => n + 1 + l.length, 0);
      if (need && got.used + need > cap) got = P.pick(scored, false, cap - need);
    }
  } finally { io.close(); }
  const L = [head, ...got.out.map(x => x.line)], ids = got.out.map(x => x.e.id);
  let used = got.used;
  if (got.anyPrivate) L.push(K.PRIV_NOTE);
  let told = 0;
  for (const line of K.withheldLines(withheld)) {
    if (used + 1 + line.length > cap) break;
    used += 1 + line.length; L.push(line); told++;
  }
  const skipped = P.skipped();
  if (!ids.length && !told) return { text: '', ids: [], why: skipped ? `the prompt quotes every match (${skipped})` : held.length ? 'only private rows matched' : 'nothing fit', warm: S.warm };
  const meant = got.out.filter(x => x.c.meaning).map(x => x.e.id);
  return { text: L.join('\n'), ids, why: '', warm: S.warm, ...(meant.length ? { meant } : {}), ...(told ? { withheld } : {}) };
}
