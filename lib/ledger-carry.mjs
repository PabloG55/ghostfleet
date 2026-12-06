// lib/ledger-carry.mjs — a stopped worker's unfinished ledger items, handed to its lead.
//
//   node lib/ledger-carry.mjs <fleet dir> <sock> <worker> <lead> [<branch> ["MERGED <n>"|"OPEN <n>"] ["<id> <id>…"]]
//   node lib/ledger-carry.mjs --ids <fleet dir> <sock> <worker>
//
// The last two are what fleet-stop learned of the worker's branch and its PR. A MERGED PR
// carries nothing: the worker's open and waiting items close in its own ledger as done with
// "PR #<n> merged" as their proof (ledger.js closeMerged), and the line says so. Otherwise each
// carried item keeps the branch and the open PR's number, which is how the lead's copy closes
// once that PR merges (ledger.js closeLanded, run by fleet-inbox).
//
// bin/fleet-stop runs this after the worker's session is killed (so its mod cannot write
// again). Its status records are the only thing that maps its name to the session ids its
// ledgers are filed under, and the kill is what deletes them: Claude's SessionEnd hook removes
// <sid>.json as the session ends, racing this. Measured on one machine: 17 of 32 stops of a
// worker that owed something found no record, carried nothing, closed nothing on a merged PR and
// printed nothing, which is the silence this file promises never to keep. So fleet-stop asks
// for the ids first (--ids, before the kill) and hands them back as the last argument; the
// records still on disk are read as well, for a caller that has none to hand. The rule is
// ledger.js's carryItems;
// this is the I/O around it. Prints one line for fleet-stop to pass on, or nothing when the
// worker owed nothing. ALWAYS exits 0: a stop that fails over a ledger leaves a live session
// nobody can retire, which is worse than an item left where it was, said out loud.
//
// Who is who, scoped by the SOCKET, as every reader here is: each fleet has a `master`, and
// worker names repeat across fleets. Every session id the worker ran under on this socket is
// carried (a record per id; fleet-stop deletes all of them), and the lead's ledger is its
// newest record's, as fleet-ledger resolves a name.
//
// When the lead's ledger cannot take them, nothing is lost and the stop goes on:
//   no record for the lead     there is no file to name. The items stay in the worker's own
//                              ledger, which a stop never deletes, and the line says how to
//                              read them (fleet-ledger --session <id> all)
//   no ledger file for it      a lead without the mod (codex, an older Claude, the ledger
//                              switched off) never reads one. Not created: items in a file
//                              nobody opens are where they already were. Same line
//   unreadable, or not JSON    written over, its history would be gone. Same line
//   kept changing              the lead's mod writes the same file between its turns; each
//                              try re-reads and re-applies (as fleet-ledger does), and after
//                              five the items stay. Same line
// The lead is written FIRST and the worker marked after it: a failure between the two leaves
// an item in both, never in neither, and carryItems skips an item the lead already holds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const L = await import(path.join(here, '..', 'mods', 'ghostfleet', 'hooks', 'ledger.js'));
// The memory (docs/MEMORY.md) hears each write this makes; without it, the write still happens.
let K = null; try { K = await import('./know.mjs'); } catch {}
const know = (file, beforeText, after, via) => {
  try { K && K.noteLedger(path.dirname(file), path.basename(file).replace(/\.ledger$/, ''), L.ledgerChanges(L.parseLedger(beforeText), after), via); } catch {}
};

const SID = /^[A-Za-z0-9._-]+$/;
const asked = process.argv[2] === '--ids';
const [dir, sock, worker, lead, branch = '', prState = '', given = ''] = process.argv.slice(asked ? 3 : 2);
const [prWord, prNum] = String(prState).trim().split(/\s+/);
const merged = prWord === 'MERGED' && /^\d+$/.test(prNum || '') ? Number(prNum) : 0;
const openPr = prWord === 'OPEN' && /^\d+$/.test(prNum || '') ? Number(prNum) : 0;
if (!dir || !sock || !worker || (!asked && (!lead || worker === lead))) process.exit(0);
const now = Number(process.env.CLAUDE_FLEET_NOW_MS) || Date.now();

const records = [];
let names = [];
try { names = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { process.exit(0); }
for (const f of names) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (r && r.session_id && (r.sock || '') === sock) records.push(r);
  } catch {}
}
const handed = String(given).split(/\s+/).filter(id => SID.test(id));
const ids = slot => [...new Set([...records.filter(r => r.slot === slot)
  .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0)).map(r => String(r.session_id)), ...(slot === worker ? handed : [])])]
  .filter(id => SID.test(id));
if (asked) { const out = ids(worker); if (out.length) console.log(out.join(' ')); process.exit(0); }

// null when the file is missing, unreadable or not a ledger: never written over.
const read = file => {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  try { const l = JSON.parse(text); if (!l || !Array.isArray(l.items)) return null; } catch { return null; }
  return { text, ledger: L.parseLedger(text) };
};
// Written beside itself and renamed over, only if nobody moved it meanwhile (fleet-ledger's rule).
const put = (file, before, ledger) => {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.carry.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(L.scrubLedger(ledger)));
    let cur = null;
    try { cur = fs.readFileSync(file, 'utf8'); } catch {}
    if (cur === before) { fs.renameSync(tmp, file); know(file, before, ledger, 'ledger-carry'); return true; }
  } catch {}
  try { fs.rmSync(tmp, { force: true }); } catch {}
  return false;
};

// ITS PR MERGED: nothing is the lead's, a not-done item included (it stays not-done where it
// is). Each of its ledgers is closed where it is, against the file as it is (five tries, as
// below); one that kept changing keeps its items, in a ledger nothing writes to any more.
if (merged) {
  let closed = 0;
  for (const id of ids(worker)) {
    const file = L.ledgerFile(dir, id);
    for (let k = 0; k < 5; k++) {
      const lw = read(file);
      const next = lw && L.closeMerged(lw.ledger, { pr: merged, nowMs: now });
      if (!next) break;
      if (put(file, lw.text, next)) { closed += lw.ledger.items.filter(i => i.state === 'open' || i.state === 'waiting').length; break; }
    }
  }
  if (closed) console.log(`closed ${closed} unfinished ledger item${closed === 1 ? '' : 's'} of '${worker}' as done: its PR #${merged} merged (nothing carried to '${lead}')`);
  process.exit(0);
}

const owed = ids(worker).map(id => ({ id, file: L.ledgerFile(dir, id) }))
  .map(w => ({ ...w, n: ((read(w.file) || {}).ledger || L.emptyLedger()).items.filter(i => L.CARRIED.has(i.state)).length }))
  .filter(w => w.n > 0);
if (!owed.length) process.exit(0);
const total = owed.reduce((k, w) => k + w.n, 0);
const plural = n => `${n} unfinished ledger item${n === 1 ? '' : 's'}`;
let carried = 0;
const stay = why => {
  console.log(`${carried ? `carried ${carried} to '${lead}'; ` : ''}${plural(total - carried)} of '${worker}' stay in its own ledger (${why}): `
    + owed.map(w => `fleet-ledger --session ${w.id} all`).join('; '));
  process.exit(0);
};

const leadId = ids(lead)[0];
if (!leadId) stay(`no session record for '${lead}' on ${sock}`);
const leadFile = L.ledgerFile(dir, leadId);
if (!fs.existsSync(leadFile)) stay(`'${lead}' keeps no ledger`);

for (const w of owed) {
  let done = false;
  for (let k = 0; k < 5 && !done; k++) {
    const lw = read(w.file), ll = read(leadFile);
    if (!ll) stay(`'${lead}''s ledger could not be read`);
    if (!lw) break;
    const r = L.carryItems(lw.ledger, ll.ledger, { from: worker, sessionId: w.id, to: lead, nowMs: now, branch, pr: openPr || '' });
    if (!r) { done = true; break; }
    if (!put(leadFile, ll.text, r.lead)) continue;
    carried += r.ids.length;
    done = true;
    // The lead holds them now; marking the worker's copies is bookkeeping, against the file
    // as it is. Should every try lose, the lead already holds them, and a later stop skips them.
    for (let j = 0; j < 5; j++) {
      const again = read(w.file);
      if (!again || put(w.file, again.text, L.markCarried(again.ledger, moved(r), { to: lead, nowMs: now }))) break;
    }
  }
}
// The worker's item id -> the lead's, for the items THIS write carried.
function moved(r) {
  return new Map(r.lead.items.filter(i => i.carried && r.ids.includes(i.id)).map(i => [i.carried.id, i.id]));
}
if (carried < total) stay(`'${lead}''s ledger kept changing under the write`);
console.log(`carried ${plural(carried)} to '${lead}' (fleet-ledger -s ${sock} ${lead} lists them)`);

