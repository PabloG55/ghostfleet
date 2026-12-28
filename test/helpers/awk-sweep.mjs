#!/usr/bin/env node
// test/helpers/awk-sweep.mjs — awk programs that count with {n}, which mawk 1.3.4 does not do.
//
//     node test/helpers/awk-sweep.mjs <file>...     one "<file>:<line>: <what>: <text>" per hit
//
// `/^[0-9a-f]{8}$/` matches eight digits in macOS's awk and in gawk. mawk 1.3.4 20200120, which is
// Debian 12's awk, reads `{8}` as those three characters, so the pattern matches nothing that is
// meant and there is no error to see. bin/fleet-adopt looked for open conversations with one: there
// it found none, listed an open one as closed, and `--go` would have opened a second copy of it.
// Count with split() and length(), or spell the repetition out.
//
// What is swept is the text of the program: the first argument of `awk` that is not an option, in
// its quotes, over as many lines as it has, and a whole .awk file. A grep or a sed beside it may
// count. A program that awk is handed in a variable is not seen.
import fs from 'node:fs';
import { isMain } from '../../lib/is-main.mjs';

const COUNT = /(?<!\$)\{\s*\d+\s*(?:,\s*\d*\s*)?\}/g;

// [{ at, text }] for every awk program in a shell text.
export function programs(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\w./-])(?:[gmn]?awk)(?=[ \t])/g)) {
    const bol = text.lastIndexOf('\n', m.index) + 1;
    if (/^\s*(?:#|\/\/|\*)/.test(text.slice(bol, m.index))) continue;       // a comment
    let i = m.index + m[0].length;
    for (;;) {
      while (/[ \t]/.test(text[i] || '')) i++;
      if (text[i] === '\\' && text[i + 1] === '\n') { i += 2; continue; }
      if (text[i] !== '-') break;
      const flag = text.slice(i, i + 2);
      let end = word(text, i);
      if (end === i + 2 && (flag === '-v' || flag === '-F' || flag === '-f' || flag === '-W')) {
        while (/[ \t]/.test(text[end] || '')) end++;
        end = word(text, end);
      }
      if (end <= i) break;
      i = end;
      if (flag === '-f') { i = -1; break; }                                   // its program is a file
    }
    if (i < 0) continue;
    const end = word(text, i);
    if (end > i) out.push({ at: i, text: text.slice(i, end) });
  }
  return out;
}
// Where the shell word that starts at i ends: quotes may span lines, and join what they touch.
function word(s, i) {
  while (i < s.length && !/[\s;&|<>()]/.test(s[i])) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return s.length; i = e + 1; continue; }
    if (c === '"') { i++; while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1; i++; continue; }
    i++;
  }
  return i;
}

export function sweep(text, { awkFile = false } = {}) {
  const out = [];
  for (const p of awkFile ? [{ at: 0, text }] : programs(text)) {
    for (const m of p.text.matchAll(COUNT)) {
      const at = p.at + m.index, from = text.lastIndexOf('\n', at) + 1, to = text.indexOf('\n', at);
      const line = text.slice(from, to < 0 ? undefined : to).trim();
      const n = text.slice(0, at).split('\n').length;
      if ((awkFile && line.startsWith('#')) || out.some(h => h.line === n)) continue;
      out.push({ line: n, what: `mawk 1.3.4 does not count with ${m[0]}`, text: line });
    }
  }
  return out;
}

if (isMain(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: awk-sweep.mjs <file>...'); process.exit(2); }
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { console.log(`${f}:0: unreadable: ${e.code}`); continue; }
    for (const h of sweep(text, { awkFile: f.endsWith('.awk') })) console.log(`${f}:${h.line}: ${h.what}: ${h.text}`);
  }
}
