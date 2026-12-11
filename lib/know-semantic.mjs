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
// and with neither, the personal profile alone. A WORK fleet is never read, whatever the switch
// says: not the work profile's log, not an event whose profile is work, not a paired machine
// labelled work. isWork() is the one test, and it is applied at every one of those doors, because
// each is a different way for the same events to arrive — a paired machine's work fleet lands in a
// cache inside the personal profile's own folder.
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
  return { profiles: list.filter(p => !isWork(p)), refused: list.filter(isWork), from };
}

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

// Every in-scope event with something to embed, as { h, title, text, t, row }. `row` is the shape
// find's rows have. THREE DOORS, each the only one that stops what it stops:
//   - a file is opened only when the profile it belongs to is in scope (the `only` filter on
//     scanRaw), so the work profile's log is never read, whatever a line in it claims to be;
//   - a paired machine labelled work is never read, whatever profile its events carry;
//   - an event is kept only when its OWN profile is in scope: a paired machine's work fleet is
//     cached inside the personal profile's folder, so the file's profile says nothing about it.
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
export function memoryItems(v, { at = Infinity, sc = scope(), env = process.env } = {}) {
  const inScope = (p) => sc.profiles.includes(p) && !isWork(p);
  const workPeers = new Set((v.peers || []).filter(p => isWork(p.label) || isWork(p.key)).map(p => p.key));
  const L = K.lensOf(v);
  const items = [], seen = new Set();
  v.scanRaw((e) => {
    if (e.t > at || seen.has(e.id) || e.kind === K.MARK) return;
    if (!inScope(e.profile)) return;
    const text = bodyOf(e);
    if (!text) return;
    const look = L.event(e);
    if (look === 'hide') return;
    seen.add(e.id);
    const mode = K.modeNow(e, L.setting(e.profile, e.src && e.src.sock)).mode;
    const item = { h: S.sha(`${e.project}\n${text}`), title: e.project, text, t: e.t, ...(look === 'withhold' ? { held: e.project } : {}),
      row: { t: e.t, project: e.project, machine: e.machine, profile: e.profile, kind: e.kind, slot: e.src && e.src.slot, id: e.id, mode, ...(look === 'mark' ? { priv: true } : {}), text: lead(e) } };
    items.push(item);
    // A map line's topics, each embedded on its own (see topicsOf): `part`, so a search ranks the
    // line once, and kept among the items so the index keeps their vectors (it drops what no item
    // names) and the warm process (lib/know-warm.mjs), which reads them, need not embed them again.
    for (const x of topicsOf(e)) items.push({ ...item, h: S.sha(`${e.project}\n${x}`), text: x, part: true });
  }, (src) => inScope(K.profileOf(src.dir, env)) && !workPeers.has(src.machine));
  return items;
}

export const storeDir = (env = process.env) => path.join(S.cacheDir(env), 'know');

// Bring the store up to date for these items (at most `budget` new texts) and rank them against
// the query. null when the runtime is not installed: the caller decides whether that is silence
// (the fallback) or HOWTO (--semantic).
export async function meaning(v, q, { at = Infinity, top = 20, budget = Infinity, floor = -Infinity, skip = new Set(), env = process.env, progress = () => {}, emb } = {}) {
  emb = emb || await S.loadEmbedder({ env, progress });
  if (!emb) return null;
  const sc = scope(env);
  const items = memoryItems(v, { at, sc, env });
  const r = await refresh(items, emb, { budget, env, progress, compactAt: Number.isFinite(at) ? 0 : 0.7 });
  const qv = await emb.embedQuery(q);
  const ranked = S.rank(r.store, items.filter(it => !it.held && !it.part && !skip.has(it.row.id)), qv, { top, floor });
  const rows = ranked.map(({ it, score }) => ({ ...it.row, score: S.round(score) }));
  // A withheld row is counted when it would have made the list: at least as near as the last row
  // shown, or above the floor when the list was not full. Its project's name is all that is said.
  const cut = ranked.length >= top ? ranked[ranked.length - 1].score : floor;
  const withheld = {};
  for (const { it } of S.rank(r.store, items.filter(it => it.held && !it.part && !skip.has(it.row.id)), qv, { top: Infinity, floor: cut })) withheld[it.held] = (withheld[it.held] || 0) + 1;
  return { rows, ...(Object.keys(withheld).length ? { withheld } : {}), profiles: sc.profiles, refused: sc.refused, events: items.filter(it => !it.part).length, embedded: r.embedded, pending: r.pending, busy: r.busy };
}
// `compactAt`: the share of live rows under which the store is rewritten without the dead ones
// (lib/semantic.mjs openStore). 0 never compacts — an answer --at a past time sees fewer events,
// and must not drop the vectors of the ones it cannot see.
export async function refresh(items, emb, { budget = Infinity, env = process.env, progress = () => {}, compactAt = 0.7 } = {}) {
  const dir = storeDir(env);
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
  if (m.refused && m.refused.length) L.push(`(not searched: ${m.refused.join(', ')} — a work fleet is never indexed)`);
  if (m.rows.some(x => x.priv)) L.push(K.PRIV_NOTE);
  for (const x of K.withheldLines(m.withheld)) L.push(x);
  return L.join('\n');
}
