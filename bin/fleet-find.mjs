#!/usr/bin/env node
// fleet-find — search a folder of markdown by MEANING, on this machine (lib/semantic.mjs).
//
//   fleet-find <folder> <query…>   the sections whose meaning is nearest the query, best first:
//                                  path, heading, snippet and score. A question in Spanish finds
//                                  a note written in English, and the other way round.
//   --top <n>                      how many (default 10)
//   --json                         data: [{path, heading, line, snippet, score[, private]}]
//   fleet-find --install           install the optional local model runtime (npm, ~480 MB, into
//                                  ~/.local/share/ghostfleet/semantic) and fetch the model's
//                                  weights once (~200 MB). Nothing you search leaves the machine.
//
// Every query brings the folder's index up to date first: the first run embeds every section
// (the folder as it already is), and each later one embeds only the sections whose text
// changed, and drops what was removed. Sections are cut at the headings. The index lives in
// ~/.cache/ghostfleet/semantic, never in the folder. Two digest files are never read, whatever
// the folder (lib/semantic.mjs, NEVER_READ). A section that says [private] keeps that mark in
// every answer.
//
// Exit: 0 answered, 1 nothing indexed, 2 usage, 3 the runtime is not installed.
import fs from 'node:fs';
import path from 'node:path';
import * as S from '../lib/semantic.mjs';

const args = process.argv.slice(2);
const flags = { top: 10 };
const pos = [];
for (let i = 0; i < args.length; i++) {
  const x = args[i];
  if (x === '--json' || x === '--install') flags[x.slice(2)] = true;
  else if (x === '-h' || x === '--help') flags.help = true;
  else if (x === '--top' || x === '-n') { const n = Number(args[++i]); if (!Number.isInteger(n) || n < 1) die(`${x} takes a whole number, at least 1`); flags.top = n; }
  else if (x === '--') { pos.push(...args.slice(i + 1)); break; }
  else if (x.startsWith('-') && x.length > 1) die(`unknown option ${x} (fleet-find --help)`);
  else pos.push(x);
}
function die(msg, code = 2) { process.stderr.write(`fleet-find: ${msg}\n`); process.exit(code); }
const say = (s) => { if (process.stderr.isTTY || process.env.CLAUDE_FLEET_SEMANTIC_VERBOSE) process.stderr.write(`fleet-find: ${s}\n`); };
if (flags.help) {
  const src = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
  process.stdout.write(src.slice(1, src.findIndex(l => l.startsWith('import '))).map(l => l.replace(/^\/\/ ?/, '')).join('\n').trim() + '\n');
  process.exit(0);
}

if (flags.install) {
  const r = S.install();
  if (!r.ok) die(`install failed: ${r.why}`, 1);
  const emb = await S.loadEmbedder({ progress: (s) => process.stderr.write(`fleet-find: ${s}\n`) });
  if (!emb) die('installed, but the runtime does not load: ' + S.HOWTO, S.NOT_INSTALLED);
  await emb.embedQuery('ready');
  process.stdout.write(`semantic search is ready: runtime in ${r.dir}, model in ${path.join(S.cacheDir(), 'models')}\n`);
  process.exit(0);
}

if (pos.length < 2) die('usage: fleet-find <folder> <query…> [--top <n>] [--json]   (fleet-find --help)');
const folder = pos[0], query = pos.slice(1).join(' ').trim();
if (!query) die('an empty query');
let root;
try { root = fs.realpathSync(folder); } catch { die(`no such folder: ${folder}`); }
if (!fs.statSync(root).isDirectory()) die(`not a folder: ${folder}`);

const emb = await S.loadEmbedder({ progress: (s) => process.stderr.write(`fleet-find: ${s}\n`) });
if (!emb) { process.stderr.write(S.HOWTO + '\n'); process.exit(S.NOT_INSTALLED); }

const dir = S.mdCorpusDir(root);
const t0 = Date.now();
const r = S.refreshMarkdown(root, dir);
const items = S.mdItems(root, r.files);
let stats = { embedded: 0, pending: 0, busy: false };
const store = S.openStore(dir, emb);
await S.withLock(dir, async () => {
  const missing = new Set(items.filter(it => !store.has(it.h)).map(it => it.h));
  const texts = S.mdTexts(root, r.files, missing);
  const todo = items.filter(it => missing.has(it.h) && texts.has(it.h)).map(it => ({ ...it, text: texts.get(it.h) }));
  if (todo.length > 50) say(`embedding ${todo.length} sections${store.size() ? '' : ' (the first run indexes the whole folder)'}…`);
  const f = await S.fill(store, emb, todo, { progress: say });
  stats = { embedded: f.embedded, pending: f.pending, busy: false };
  store.save({ live: new Set(items.map(it => it.h)) });
  r.save();
}, () => { stats = { embedded: 0, pending: items.filter(it => !store.has(it.h)).length, busy: true }; });

const qv = await emb.embedQuery(query);
const rows = S.rank(store, items, qv, { top: flags.top }).map(({ it, score }) => ({
  path: it.rel, heading: it.heading, line: it.line, snippet: it.snippet, score: S.round(score),
  ...(it.private ? { private: true } : {}),
}));
const index = { files: Object.keys(r.files).length, sections: items.length, ...stats, changed: r.changed, dropped: r.dropped, ms: Date.now() - t0 };

if (flags.json) {
  process.stdout.write(JSON.stringify({ query, folder: root, results: rows, index }) + '\n');
} else {
  if (!rows.length) process.stdout.write(`nothing indexed under ${folder}\n`);
  rows.forEach((x, i) => {
    process.stdout.write(`${String(i + 1).padStart(2)}. ${x.score.toFixed(3)}  ${x.path}:${x.line}${x.heading ? `  ${x.heading}` : ''}${x.private ? '  [private]' : ''}\n      ${x.snippet}\n`);
  });
  if (stats.busy) process.stdout.write(`(another fleet-find is indexing this folder; ${stats.pending} section${stats.pending === 1 ? '' : 's'} not searched yet)\n`);
}
process.exit(rows.length ? 0 : 1);
