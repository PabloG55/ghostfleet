// lib/know-semantic.mjs — the fleet's memory, searched by MEANING (lib/semantic.mjs does the
// embedding). `fleet-know find` uses it two ways:
//
//   find <text>              words first, as always. When the words are THIN — fewer than THIN
//                            events hold every one of them — the nearest events by meaning are
//                            added after the word matches, each with its score.
//   find --semantic <text>   meaning only, ranked: the same rows find returns, plus a score.
//   index                    embed every event not embedded yet; the first run is all of them.
//
// WHICH MEMORY. A config switch, not a code change: `profiles` in
// ~/.config/ghostfleet/semantic.json (CLAUDE_FLEET_SEMANTIC_PROFILES overrides it, comma-separated),
// and with neither, the personal profile alone.
//
// A WORK PROFILE IS SEARCHED ONLY WHERE IT LIVES, AND ONLY BY ITSELF. It is off unless the switch
// names it, and then three things hold, each for its own reason:
//   - SIDES. A caller whose own profile is a work profile the switch names is answered by meaning
//     from that profile alone; every other caller from the other profiles alone, as it always was.
//     A machine whose only fleet is the work account had a memory its sessions were briefed from
//     and recalled by words, and not by meaning; the model runs here and the vectors stay in this
//     machine's cache, so the work memory never leaves the machine either way. What must not move
//     is who reads it: a personal lead never gets a work row by meaning, on a machine where work is
//     on as anywhere else, and even when the work profile shares with it by words. sideOf() says
//     which side a caller is on and admits() is the one test of a row against it, run by every
//     door a row comes in by: the find fallback and --semantic (memoryItems), and the recall and
//     the look-first check (lib/know-recall.mjs search), which put each row the warm process
//     names through it. The warm process answers scores alone, so the caller's test is the one
//     that holds.
//   - ONLY THIS MACHINE'S OWN. A work row is read from the work profile's own log and nowhere else.
//     A paired machine's work fleet is cached inside a profile's own folder (the work one's
//     included, on a machine whose only fleet is work), so a file is judged by where it is and an
//     event by what it says, and a work row needs both to be this machine's work log: a paired
//     machine's cache is never opened for it, an event elsewhere whose profile says work is
//     dropped, and a paired machine labelled work is never read at all. A line in the work log
//     that says it is another profile is dropped too: that log holds work.
//   - APART. Work vectors are kept in a folder of their own (storeDir(env, 'work'), `know-work`
//     beside `know`), each under its own lock: a compaction or a scan for another profile never
//     opens them, and deleting that folder deletes the whole work index.
// Without the switch naming it, none of this happens: no work file is opened, no work vector is
// made, and a work caller gets the answer it always got.
//
// INCREMENTAL by the text's hash. Every query scans the in-scope events (as `find` does), and an
// event whose text has no vector yet is embedded then: nothing is embedded at write time, where a
// hook would have to load a 200 MB model. The fallback embeds at most FALLBACK_BUDGET new texts per
// query so a word search never turns into a minutes-long index build, and says how many it left;
// --semantic and `index` embed everything. A forgotten event is gone from the scan, so it is gone
// from every answer, and its vector goes at the next compaction.
//
// [private] STAYS [private]: a row carries the event's privacy mode exactly as find's rows do,
// and renderFind marks it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as K from './know.mjs';
import * as S from './semantic.mjs';

// THIN: fewer word matches than this, and meaning joins in. One or two events that happen to hold
// every word of a several-word question are as likely to be an accident as an answer — and a
// question that matched three or more was answered by its words, which then keep the page to
// themselves, exactly as before.
export const THIN = 3;
// A fallback row must score at least FLOOR. Without one, a question with no answer in the memory
// still gets ten "nearest" rows. --semantic has no floor: it was asked for a ranking.
// Measured on a memory of ~19.5k distinct texts: six questions it holds no answer to (volcanoes,
// knitting, photosynthesis in Spanish…) scored 0.18–0.34 at best, and six it does answer, in either
// language, 0.51–0.64, with the fifth row still above 0.47. 0.3 let three of the six through.
export const FLOOR = 0.4;
export const FALLBACK_BUDGET = 256;
export const DEFAULT_PROFILES = ['personal'];

export const isWork = (label) => /(^|[^a-z0-9])work([^a-z0-9]|$)/i.test(String(label || ''));
export const configFile = (env = process.env) => path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'ghostfleet', 'semantic.json');
// `profiles`: what the switch names that is not work, read together through the reader's lens as
// always. `work`: the work profiles it names, each searched apart (see the header).
export function scope(env = process.env) {
  let asked = null, from = 'default';
  if (env.CLAUDE_FLEET_SEMANTIC_PROFILES !== undefined) { asked = env.CLAUDE_FLEET_SEMANTIC_PROFILES.split(','); from = 'env'; }
  else {
    try {
      const j = JSON.parse(fs.readFileSync(configFile(env), 'utf8'));
      if (Array.isArray(j.profiles)) { asked = j.profiles.map(String); from = configFile(env); }
    } catch {}
  }
  const list = (asked || DEFAULT_PROFILES).map(s => s.trim()).filter(Boolean);
  return { profiles: list.filter(p => !isWork(p)), work: [...new Set(list.filter(isWork))], from };
}
// THE CALLER'S SIDE: the work profile it is answered from, or '' for the other profiles. Its own
// profile decides, and a work profile counts only when the switch names it: otherwise a work
// caller is on the other side, where it always was. The owner at his own terminal reads as no
// project's session (lib/know.mjs OWNER), and is placed by the fleet his environment names, as
// everything else he runs there is.
export const callerProfile = (R, env = process.env, fleetDir = '') => (R && R.profile) || K.profileOf(fleetDir || K.fleetDirOf(env), env);
export const sideOf = (profile, sc) => (isWork(profile) && sc.work.includes(profile) ? profile : '');
// May a row found by meaning reach a caller on `side`? `profile` is what the event says it is,
// `file` the profile of the folder its log is in, `local` whether that log is this machine's own
// rather than a paired machine's cache. On the work side: that work profile's own log, and the
// event saying so too. On the other: nothing that is work by either.
export function admits(side, { profile, file, local }) {
  const work = isWork(profile) || isWork(file);
  if (!side) return !work;
  return work && profile === side && file === side && local === true;
}
// Where each side's vectors live: the other profiles' in `know`, as always, and each work
// profile's in a folder of its own beside it.
export const storeDir = (env = process.env, side = '') => path.join(S.cacheDir(env), side ? `know-${String(side).replace(/[^A-Za-z0-9_-]/g, '_')}` : 'know');
// For `fleet-know index`, which embeds every side's texts, each into its own store.
export const ALL = Symbol('every side');

const FIELDS = ['text', 'said', 'note', 'task', 'decisions', 'understood', 'question', 'answer', 'reason', 'proof', 'why', 'title', 'subject'];
const TEXT_MAX = 2000;
export function bodyOf(e) {
  const f = e.f || {};
  return S.cut(FIELDS.filter(k => typeof f[k] === 'string' && f[k].trim()).map(k => f[k].trim()).join('\n'), TEXT_MAX);
}
function lead(e) {
  const f = e.f || {};
  const k = FIELDS.find(x => typeof f[x] === 'string' && f[x].trim());
  return k ? `${k}: ${S.snippetOf(f[k], 160)}` : '';
}

// Every in-scope event on the caller's side with something to embed, as { h, title, text, t, row,
// store }. `row` is the shape find's rows have; `store` is the side whose index holds its vector
// ('' or a work profile, see storeDir). `side` is the caller's (sideOf), or ALL for the index.
// THE DOORS, each the only one that stops what it stops:
//   - a file is opened only when the profile it belongs to is on the side asked for (the `only`
//     filter on scanRaw): a work profile's folder only for its own log, never for the paired
//     machines' caches beside it; another profile's folder for its log and those caches;
//   - a paired machine labelled work is never read, whatever profile its events carry;
//   - an event is kept only when its OWN profile is on that side, and a work event only when it
//     is in its own profile's log: a paired machine's work fleet is cached inside a profile's
//     folder, so the file's profile says nothing about it, and a line in the work log that claims
//     another profile is no other profile's.
// Through the reader's lens (lib/know.mjs reach), as find reads the same lines: what it may not see
// is not an item, and what is withheld from it is an item marked `held` with its project, ranked
// only to be counted. The index reads as the owner, so every text is embedded once, on this machine.
// A LINE ON THE MAP IS A LIST. What a project knows (`fleet-know knows`) and what it is (`describe`)
// are a few topics in one line, and the whole line embedded is the average of all of them: an ask
// about one topic scores against the mix. Measured on a real line of ten topics, a question about
// the one it named first scored 0.45 to 0.54 against the whole line. So each topic is embedded too,
// with what the line says before its colon (whose topics these are) in front, and a line scores
// what its best topic scores. Split at the commas and semicolons outside brackets: "its stores
// (Postgres, Redis, S3)" is one topic.
export const MAP_KINDS = new Set(['project.knows', 'project.about']);
const TOPICS_MAX = 16;
export function topicsOf(e) {
  if (!e || !MAP_KINDS.has(e.kind)) return [];
  const t = String((e.f && e.f.text) || '').replace(/\s+/g, ' ').trim();
  if (t.length < 40) return [];
  let head = '', body = t;
  const c = t.indexOf(': ');
  if (c > 0 && c < 80) { head = t.slice(0, c).trim(); body = t.slice(c + 2); }
  const parts = [];
  let depth = 0, cur = '';
  for (const ch of body) {
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth) depth--;
    if (!depth && (ch === ',' || ch === ';')) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  const out = parts.map(x => x.trim().replace(/^(?:and|or|y|o|e)\s+/i, '').replace(/[.]$/, '')).filter(x => x.length >= 3);
  if (out.length < 2) return [];
  return out.slice(0, TOPICS_MAX).map(x => (head ? `${head}: ${x}` : x));
}
export function memoryItems(v, { at = Infinity, sc = scope(), env = process.env, side = sideOf(callerProfile(v.reader, env), sc) } = {}) {
  // A caller has one side; the index files each event under the side that admits it.
  const sides = side === ALL ? ['', ...sc.work] : [side];
  const inScope = (p) => sc.profiles.includes(p) && !isWork(p);
  const workPeers = new Set((v.peers || []).filter(p => isWork(p.label) || isWork(p.key)).map(p => p.key));
  const L = K.lensOf(v);
  const items = [], seen = new Set();
  v.scanRaw((e, src) => {
    if (!src || e.t > at || seen.has(e.id) || e.kind === K.MARK) return;
    const store = sides.find(sd => admits(sd, { profile: e.profile, file: K.profileOf(src.dir, env), local: !src.machine }));
    if (store === undefined || (!store && !inScope(e.profile))) return;
    const text = bodyOf(e);
    if (!text) return;
    const look = L.event(e);
    if (look === 'hide') return;
    seen.add(e.id);
    const mode = K.modeNow(e, L.setting(e.profile, e.src && e.src.sock)).mode;
    const item = { h: S.sha(`${e.project}\n${text}`), title: e.project, text, t: e.t, store, ...(look === 'withhold' ? { held: e.project } : {}),
      row: { t: e.t, project: e.project, machine: e.machine, profile: e.profile, kind: e.kind, slot: e.src && e.src.slot, id: e.id, mode, ...(look === 'mark' ? { priv: true } : {}), text: lead(e) } };
    items.push(item);
    // A map line's topics, each embedded on its own (see topicsOf): `part`, so a search ranks the
    // line once, and kept among the items so the index keeps their vectors (it drops what no item
    // names) and the warm process (lib/know-warm.mjs), which reads them, need not embed them again.
    for (const x of topicsOf(e)) items.push({ ...item, h: S.sha(`${e.project}\n${x}`), text: x, part: true });
  }, (src) => {
    const fp = K.profileOf(src.dir, env);
    if (isWork(fp)) return !src.machine && sides.includes(fp);
    return sides.includes('') && inScope(fp) && !workPeers.has(src.machine);
  });
  return items;
}

// Bring the caller's store up to date for these items (at most `budget` new texts) and rank them
// against the query. null when the runtime is not installed: the caller decides whether that is
// silence (the fallback) or HOWTO (--semantic). Only the caller's side is read, so only its store
// is opened: a personal search never opens the work index, and a work search never opens the other.
export async function meaning(v, q, { at = Infinity, top = 20, budget = Infinity, floor = -Infinity, skip = new Set(), env = process.env, progress = () => {}, emb } = {}) {
  emb = emb || await S.loadEmbedder({ env, progress });
  if (!emb) return null;
  const sc = scope(env);
  const side = sideOf(callerProfile(v.reader, env), sc);
  const items = memoryItems(v, { at, sc, env, side });
  const r = await refresh(items, emb, { budget, env, progress, compactAt: Number.isFinite(at) ? 0 : 0.7, stores: [side] });
  const qv = await emb.embedQuery(q);
  const ranked = S.rank(r.store, items.filter(it => !it.held && !it.part && !skip.has(it.row.id)), qv, { top, floor });
  const rows = ranked.map(({ it, score }) => ({ ...it.row, score: S.round(score) }));
  // A withheld row is counted when it would have made the list: at least as near as the last row
  // shown, or above the floor when the list was not full. Its project's name is all that is said.
  const cut = ranked.length >= top ? ranked[ranked.length - 1].score : floor;
  const withheld = {};
  for (const { it } of S.rank(r.store, items.filter(it => it.held && !it.part && !skip.has(it.row.id)), qv, { top: Infinity, floor: cut })) withheld[it.held] = (withheld[it.held] || 0) + 1;
  // `apart`: what the switch names that this caller's side does not search, said so the answer
  // is not read as everything there is.
  return { rows, ...(Object.keys(withheld).length ? { withheld } : {}), profiles: side ? [side] : sc.profiles, apart: side ? sc.profiles : sc.work, side, events: items.filter(it => !it.part).length, embedded: r.embedded, pending: r.pending, busy: r.busy };
}
// One store per side (storeDir), each refreshed under its own lock and compacted against its own
// items alone, so what one side cannot see never costs another side its vectors. `stores` names
// sides to open even with no item (a side with nothing left is compacted to nothing, as one store
// always was); a budget is shared by all of them, in that order. `store` in the answer reads
// whichever of them holds a hash: one text has the same vector in any store.
//   `compactAt`: the share of live rows under which a store is rewritten without the dead ones
// (lib/semantic.mjs openStore). 0 never compacts — an answer --at a past time sees fewer events,
// and must not drop the vectors of the ones it cannot see.
export async function refresh(items, emb, { budget = Infinity, env = process.env, progress = () => {}, compactAt = 0.7, stores = [''] } = {}) {
  const groups = new Map(stores.map(k => [k, []]));
  for (const it of items) { const k = it.store || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
  const opened = [];
  let embedded = 0, pending = 0, busy = false, left = budget;
  for (const [k, list] of groups) {
    const r = await refreshOne(list, emb, storeDir(env, k), { budget: left, progress, compactAt });
    opened.push(r.store);
    embedded += r.embedded; pending += r.pending; busy = busy || r.busy;
    left = Math.max(0, left - r.embedded);
  }
  const store = {
    get: (h) => { for (const s of opened) { const x = s.get(h); if (x) return x; } return null; },
    has: (h) => opened.some(s => s.has(h)),
    size: () => opened.reduce((n, s) => n + s.size(), 0),
  };
  return { store, embedded, pending, busy };
}
async function refreshOne(items, emb, dir, { budget, progress, compactAt }) {
  const store = S.openStore(dir, emb);
  let out = { store, embedded: 0, pending: 0, busy: false };
  await S.withLock(dir, async () => {
    const missing = items.filter(it => !store.has(it.h));
    if (missing.length > FALLBACK_BUDGET && budget === Infinity) progress(`embedding ${new Set(missing.map(x => x.h)).size} texts${store.size() ? '' : ' (the first run indexes everything already recorded)'}…`);
    const f = await S.fill(store, emb, missing, { budget, progress });
    store.save(compactAt ? { live: new Set(items.map(it => it.h)), minLive: compactAt } : {});
    out = { store, embedded: f.embedded, pending: f.pending, busy: false };
  }, () => { out = { store, embedded: 0, pending: new Set(items.filter(it => !store.has(it.h)).map(it => it.h)).size, busy: true }; });
  return out;
}

export function renderMeaning(m, now = Date.now(), { header = '' } = {}) {
  const L = [];
  if (header) L.push(header);
  if (!m.rows.length) L.push(header ? '  (nothing near enough)' : 'not recorded: nothing in the memory is near that');
  for (const x of m.rows) L.push(`${x.score.toFixed(3)}  ${K.ago(x.t, now).padEnd(8)} ${`${x.project}@${x.machine}`.padEnd(22)} ${x.kind.padEnd(13)} ${x.slot ? `${x.slot}: ` : ''}${x.text}${x.priv ? '  [private]' : ''}  ${x.id}`);
  if (m.pending) L.push(`(${m.pending} recorded text${m.pending === 1 ? ' is' : 's are'} not embedded yet${m.busy ? ': another search is embedding them' : ''} — fleet-know index embeds them all)`);
  if (m.apart && m.apart.length) L.push(`(not searched from here: ${m.apart.join(', ')} — ${m.side ? 'a work session searches its own profile alone' : "a work profile is searched by meaning from its own sessions alone"})`);
  if (m.rows.some(x => x.priv)) L.push(K.PRIV_NOTE);
  for (const x of K.withheldLines(m.withheld)) L.push(x);
  return L.join('\n');
}
