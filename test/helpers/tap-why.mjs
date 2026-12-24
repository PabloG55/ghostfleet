#!/usr/bin/env node
// test/helpers/tap-why.mjs — why a `node --test` run failed, read from its TAP on stdin.
//
//     T="$(node --test --test-reporter=tap … 2>&1)"
//     node "$ROOT/test/helpers/tap-why.mjs" <<< "$T"
//
// Prints nothing for a run that passed. The groups that run node tests kept only the `not ok` line,
// which is the test's name: a relay group went red twice on a CI runner, on a different test each
// time, and the log could not say which assertion it was or what it had read. Neither could be made
// to fail again on another machine, so the reason was gone with the runner.
//
// BOUNDED, because one broken setup fails every test of a file with the same error: MAX_TESTS
// tests, and for each a few lines of each field.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_TESTS = 3, MAX_COLS = 200;
const FIELDS = { error: 8, expected: 3, actual: 3, location: 1, stack: 2 };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..') + path.sep;

const text = fs.readFileSync(0, 'utf8');
const lines = text.split('\n');
const tidy = (l) => { const s = l.replaceAll(`file://${ROOT}`, '').replaceAll(ROOT, ''); return s.length > MAX_COLS ? `${s.slice(0, MAX_COLS)}…` : s; };
const show = (key, ls) => {
  const some = ls.slice(0, FIELDS[key]).map(tidy);
  if (ls.length > some.length && key !== 'stack') some.push(`… and ${ls.length - some.length} more`);
  some.forEach((l, i) => console.log(`       ${(i ? '' : `${key}:`).padEnd(10)}${l}`));
};

const failed = [];
let notes = [];                              // what the file printed since the last result: TAP's `#` lines
for (let i = 0; i < lines.length; i++) {
  if (/^# (?!Subtest: )/.test(lines[i])) { notes.push(lines[i].slice(2)); continue; }
  const m = /^( *)(not )?ok \d+/.exec(lines[i]);
  if (!m) continue;
  const said = notes; notes = [];
  if (!m[2] || / # TODO\b/.test(lines[i])) continue;       // a failing todo fails no run
  // The YAML block under it: `key: value`, or `key:` with its lines indented further.
  const pad = `${m[1]}  `, f = {};
  if (lines[i + 1] === `${pad}---`) {
    let key = null;
    const name = lines[i];
    for (i += 2; i < lines.length && lines[i] !== `${pad}...`; i++) {
      const l = lines[i].slice(pad.length), kv = /^(\w+):(?: (.*))?$/.exec(l);
      if (kv) { key = kv[1]; f[key] = kv[2] && !/^[|>]-?$/.test(kv[2]) ? [kv[2]] : []; }
      else if (key && l.trim()) f[key].push(l.slice(2));
    }
    f.name = name.trim();
  } else f.name = lines[i].trim();
  // A parent says only "1 subtest failed", and the subtest is already here.
  if (failed.length && /subtestsFailed/.test(f.failureType?.[0] || '')) continue;
  // A file that died says only "test failed"; what it died of is what it printed on the way out.
  if (f.exitCode && said.length) {
    const at = said.findIndex((l) => /\b\w*Error\b.*:/.test(l));
    f.error = at >= 0 ? said.slice(at, at + 4) : said.slice(-4);
  }
  // Node's own frames say nothing about the test.
  if (f.stack) f.stack = f.stack.filter((l) => !/\(node:|\bnode:internal/.test(l));
  failed.push(f);
}

for (const f of failed.slice(0, MAX_TESTS)) {
  console.log(`     ${tidy(f.name)}`);
  for (const key of Object.keys(FIELDS)) if (f[key]?.length) show(key, f[key]);
}
if (failed.length > MAX_TESTS) console.log(`     … and ${failed.length - MAX_TESTS} more that failed`);
// Killed, or never started: no test says so, and the end of what it printed is all there is.
if (!failed.length && !/^# fail 0$/m.test(text)) {
  console.log('     the run ended before its summary, and said last:');
  for (const l of lines.filter((x) => x.trim()).slice(-5)) console.log(`       ${tidy(l)}`);
}
