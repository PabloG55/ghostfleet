// lib/know-brief.mjs — the lead's briefing: what a project's master is told at SessionStart so it
// does not ask the owner what the owner already decided (docs/MEMORY.md). Experimental, behind
// `know-brief` (lib/experimental.mjs): hooks/fleet-event.sh is the gate, and with the switch off
// nothing here runs.
//
// IT IS A READ OF THIS PROFILE'S SNAPSHOT AND NOTHING ELSE. A session start waits on it, so it asks
// no paired machine and saves no file: localView() in lib/know.mjs. The hook holds it to a budget
// from the outside, because a synchronous read that hangs also blocks any timer set inside it.
//
// THE CAP IS WHAT THE OUTPUT IS BUILT AROUND, not a check at the end. Claude Code turns a hook's
// output over 10,000 characters into a file the model is not asked to read, so a log that grew past
// that would silently brief nobody. Cut by whole lines, so 500 rules cannot starve the three things
// waiting on the owner.
//
// RULES FIRST, because a rule the lead was not told about is one it breaks, and a waiting item it was
// not told about is one fleet_know still lists. Sharing the cap evenly did the wrong thing: 13 rules
// and 8 waiting items, each section taking a line in turn, cut the 3 oldest rules, which are the
// ones that have stood longest, while every waiting item showed.
import * as K from './know.mjs';
import { holdLine, readHolds } from './hold.mjs';

export const BRIEF_CAP = 2000;
const LINE_TEXT = 130;
// A long rule gives up its tail before any rule gives up its line, but not past where it stops
// saying anything: below this, the line is an id and a fragment.
const RULE_TEXT_MIN = 48;
// A decision's words are quoted whole where they can be, and a longer one keeps both ends: the
// condition is as often at the end of what the owner said as at the start.
const WORDS_TEXT = 400;
// Claude Code turns a hook's output past 10,000 characters into a file nobody is asked to read.
const HARD_CAP = 9500;
// THE HOLDS (bin/fleet-hold), above everything and outside the fit: the one that matters was
// among the lines a cut dropped. They print whatever the memory says, since a hold is the
// machine's and not a project's.
export function holdsBlock(env = process.env) {
  const r = readHolds(env);
  if (!r.ok) return `HOLDS: ${r.file} cannot be read (${r.why}). Merges and deploys are refused until the owner repairs or removes it.`;
  if (!r.holds.length) return '';
  return ['HOLDS (do not merge, push to staging or main, or deploy these; only the owner releases one)', ...r.holds.map(h => `- ${holdLine(h)}`)].join('\n');
}
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const stamp = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const more = (n) => `+${n} more: fleet_know`;
// WHO KNOWS WHAT is a pointer, not the facts, and it is small: the other projects' lines on the map,
// at most this much of the briefing, each line cut to a phrase.
const WHO_CAP = 300;
const WHO_TEXT = 80;
// The one line on how to read all of this, in the head so no cut takes it.
export const LOOK_FIRST = 'Memory is a record, not proof of current state: before you ask the owner something, or tell him something waits on him, check fleet_know who:"<it>" and ask the project that knows.';

// Every section's budget, in the order it is claimed. A section's tail is reserved up front, at the
// longest it could read. Then:
//   a `first` section gets all of it but a floor: one line for each of the others, so 500 rules leave
//     a heading and a first line for what waits, and nothing else. `shrink` hands it the room it has,
//     so its lines can give up text before any of them gives up its place. A section that fits
//     hands its tail back, and one that does not pays for `note`, the line that says so
//   and what is left is shared, each section's next line in turn while it fits. What one does not
//     use goes to the others.
// With no `first` section there is only the sharing.
export function fit(head, sections, cap = BRIEF_CAP) {
  const live = sections.filter(s => s.rows.length).map(s => ({ ...s, take: 0 }));
  let used = head.length;
  for (const s of live) used += 1 + s.title.length + 1 + more(s.rows.length).length;
  const first = live.find(s => s.first);
  if (first) {
    const floor = live.filter(s => s !== first).reduce((n, s) => n + 1 + s.rows[0].text.length, 0);
    const tail = 1 + more(first.rows.length).length;
    if (first.shrink) first.rows = first.shrink(cap - used - floor + tail);
    const whole = first.rows.reduce((n, r) => n + 1 + r.text.length, 0);
    if (used + whole - tail + floor <= cap) { used += whole - tail; first.take = first.rows.length; }
    else {
      first.over = true;
      used += 1 + first.note.length;
      for (; first.take < first.rows.length; first.take++) {
        const cost = 1 + first.rows[first.take].text.length;
        if (used + cost + floor > cap) break;
        used += cost;
      }
    }
  }
  // A `first` section cut short has had everything but the floor, and the floor is the others' first
  // lines: left to the round, its next line would take them, and a heading would sit over nothing.
  const others = first && first.over ? live.filter(s => s !== first) : live;
  for (let moved = true; moved;) {
    moved = false;
    for (const s of others) {
      if (s.take >= s.rows.length) continue;
      const cost = 1 + s.rows[s.take].text.length;
      if (used + cost > cap) continue;
      used += cost;
      s.take++;
      moved = true;
    }
    if (others !== live) break;
  }
  const lines = [head], ids = [];
  for (const s of live) {
    lines.push(s.title);
    if (s.over && s.take < s.rows.length) lines.push(s.note);
    for (const r of s.rows.slice(0, s.take)) { lines.push(r.text); if (r.id) ids.push(r.id); }
    if (s.take < s.rows.length) lines.push(more(s.rows.length - s.take));
  }
  // Only a head longer than the cap can land here, and then the whole lines come off the end.
  while (lines.length > 1 && lines.join('\n').length > cap) lines.pop();
  const text = lines.join('\n');
  return text.length > cap ? { text: '', ids: [] } : { text, ids };
}

const AUTH_ORDER = { owner: 0, lead: 1 };
// Only what is shown marked: a sensitive row of this session's own project, or a rule its writer
// put in front of the whole profile. A plain row of a private project reads as any other.
const privTag = (x) => (x.priv ? ' [private]' : '');
// What survives a cut: the owner's over a lead's, then what reaches every project before what names
// one, then the newest. It is the order the lines print in whether or not anything is cut, so a
// briefing does not rearrange itself on the day the thirteenth rule arrives.
const reach = (r) => (K.scopeKind(r.scope) === 'project' ? 1 : 0);
const RULES_OVER = 'RULES DO NOT ALL FIT: the end of this order is cut, owner first, then profile and all before project, then newest.';

// `source` is the SessionStart source. `fleetDir` and `sock` name the session's fleet.
export function compose(opts) {
  const holds = holdsBlock(opts.env || process.env);
  const r = composeMemory({ ...opts, holds });
  if (r.text || !holds) return r;
  return { ...r, text: `[fleet] Briefing, as of ${stamp(opts.now || Date.now())}.\n${holds}`, ids: [] };
}

function composeMemory({ fleetDir, sock = '', agent, source = 'startup', now = Date.now(), env = process.env, holds = '' }) {
  const { mode } = K.privacyFor(fleetDir, sock);
  if (mode === 'exclude') return { text: '', ids: [], why: 'excluded' };
  // Read as the session it is for: its project's sensitive rows marked, nobody else's at all.
  const v = K.localView(fleetDir, env, K.readerOf(env, { sock, agent, fleetDir }));
  if (!v.events) return { text: '', ids: [], why: 'nothing in the log' };
  const profile = K.profileOf(fleetDir, env);
  const reg = sock ? K.resolveProject({ sock }) : null;
  const project = reg && reg.known ? reg.name : '';
  const rules = K.rulesFor(v, { profile, project });
  const rows = { rules: [], decisions: [], waits: [], flight: [], who: [] };
  // Each line names its scope, and the title says which wins, so a project rule printed under an
  // owner's `all` rule is not read as losing to it.
  // A fleet with no project of its own cannot tell whether a `project:` rule is about it, and the
  // reading that lists them all is for a person asking what the profile holds, not for a lead who
  // would take another project's rule as its own.
  const applying = rules.live.filter(r => project || K.scopeKind(r.scope) !== 'project')
    .sort((a, b) => AUTH_ORDER[a.authority] - AUTH_ORDER[b.authority] || reach(a) - reach(b) || b.t - a.t);
  const ruleRows = (width) => applying.map(r => ({ id: r.id, text: `- ${r.id} [${r.authority} ${r.scope}${r.shared ? `, from ${r.from}` : ''}] ${clip(r.text, width)}${privTag(r)}` }));
  rows.rules = ruleRows(LINE_TEXT);
  // The widest clip at which every rule fits in `room`, or the narrowest there is. Only a line
  // longer than the width pays, so a short rule never loses a word to a long one's length.
  const ruleBudget = (room) => {
    for (let w = LINE_TEXT; w > RULE_TEXT_MIN; w -= 2) {
      const r = ruleRows(w);
      if (r.reduce((n, x) => n + 1 + x.text.length, 0) <= room) return r;
    }
    return ruleRows(RULE_TEXT_MIN);
  };
  const hit = project ? K.findProject(v, `${project}/${profile}`).hit : null;
  if (hit) {
    for (const d of K.screenRows(v, hit.id, 'decision', K.decisionsHolding(v.g, hit.id).filter(x => K.TRUSTED.includes(x.authority)))) {
      const words = d.words ? `"${K.clipEnds(d.words, WORDS_TEXT).replace(/\s+/g, ' ')}"` : '';
      const said = !words ? clip(d.text, LINE_TEXT) : d.text === `“${d.words}”` ? words : `${clip(d.text, LINE_TEXT)} — their words: ${words}`;
      rows.decisions.push({ id: d.id, text: `- ${d.id} [${d.authority}] ${said}${privTag(d)}` });
    }
    for (const x of K.screenRows(v, hit.id, 'fact', K.factsHolding(v.g, hit.id, { machine: hit.machine }).filter(x => K.TRUSTED.includes(x.authority)))) {
      rows.decisions.push({ id: x.id, text: `- ${x.id} [${x.authority}] ${clip(x.key, 40)} = ${clip(x.value, LINE_TEXT - 40)}${privTag(x)}` });
    }
    // Not a session's state this minute: that is what fleet_know is for, and it would be stale
    // before the first prompt.
    const b = K.brief(v, `${project}@${hit.machine}/${profile}`, { now });
    for (const w of (b ? b.waiting : []).filter(w => !w.live)) {
      // A PR's line already names its number; anything else leads with what to ask fleet_know for.
      const named = w.ref && !String(w.ref).startsWith('pr#') ? `${w.ref} ` : '';
      rows.waits.push({ id: w.ref, text: `- ${named}${clip(w.what, LINE_TEXT + 20)}${privTag(w)}` });
    }
    // THE WORK IN FLIGHT, WITH WHAT IT IS FOR, and only the work that was given a why. A lead that
    // remembers "run the 80 items" and has lost the reason is the lead that cancels them: the task
    // survives a compaction on its own, and the reason has to be put back beside it. A branch
    // spawned before there was a why is not listed, so a briefing reads as it did until one is given.
    for (const br of (b ? b.branches : []).filter(x => x.why)) {
      rows.flight.push({ id: br.id, text: `- ${br.worker || br.name}: ${clip(br.task && br.task !== '-' ? br.task : br.name, 70)} — ${clip(br.why, LINE_TEXT - 40)}` });
    }
  }
  // WHO KNOWS WHAT: the other projects of this profile with a line on the map (lib/know.mjs mapOf),
  // what each said it knows, or else what it is. The map is read through the same lens as every
  // row: a line this session may not read is left out, not counted, since the project's name and
  // what it is are already on the map, and a sealed project is not on it at all.
  const ownLine = (e) => (sock && e.sock ? e.sock === sock : !!project && e.name === project && e.local);
  let whoUsed = 0;
  for (const e of K.mapOf(v)) {
    if (e.profile !== profile || ownLine(e)) continue;
    const pick = [e.knows, e.about].find(l => l && l.seen !== 'withhold');
    if (!pick) continue;
    const text = `- ${e.name}${e.local ? '' : `@${e.machine}`} ${pick === e.knows ? 'knows' : 'is'}: ${clip(pick.text, WHO_TEXT)}${pick.seen === 'mark' ? ' [private]' : ''}`;
    if (whoUsed + 1 + text.length > WHO_CAP) break;
    rows.who.push({ text });
    whoUsed += 1 + text.length;
  }
  const empty = !rows.rules.length && !rows.decisions.length && !rows.waits.length && !rows.flight.length;
  const anyPrivate = [...rows.rules, ...rows.decisions, ...rows.waits, ...rows.who].some(r => r.text.endsWith(' [private]'));
  // A fresh session has nothing to replace. One that resumes or compacts may be holding an earlier
  // briefing whose rules have since closed, and saying nothing would leave those standing: unless
  // nothing here was ever on record, when there is no such briefing, and an empty log stays silent.
  if (empty && !rows.who.length && (source === 'startup' || !K.anythingEverHeld(v.g, profile, hit ? hit.id : ''))) return { text: '', ids: [], why: 'nothing to brief' };
  const head = [
    `[fleet] Briefing for ${project || `the ${profile} profile`}, as of ${stamp(now)}. It REPLACES any earlier briefing in this conversation. Live state comes from fleet_know.`,
    LOOK_FIRST,
    ...(anyPrivate ? [K.PRIV_NOTE] : []),
    ...(holds ? [holds] : []),
    ...(empty ? ['No rules, decisions or waits on record now; anything an earlier briefing named has closed.'] : []),
  ].join('\n');
  // The holds are on top of the cap, not out of it, so they cost the rules nothing.
  const cap = Math.max(head.length, Math.min(BRIEF_CAP + (holds ? holds.length + 1 : 0), HARD_CAP));
  return { ...fit(head, [
    { title: `RULES (${K.RULE_PRECEDENCE})`, rows: rows.rules, first: true, shrink: ruleBudget, note: RULES_OVER },
    { title: 'DECISIONS THAT HOLD (owner and lead only)', rows: rows.decisions },
    { title: 'WAITING ON THE OWNER', rows: rows.waits },
    { title: 'IN FLIGHT, AND WHY', rows: rows.flight },
    { title: 'WHO KNOWS WHAT (ask its lead: fleet_know who:"<question>")', rows: rows.who },
  ], cap), project };
}
