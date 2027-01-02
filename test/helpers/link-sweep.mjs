#!/usr/bin/env node
// test/helpers/link-sweep.mjs — commands that look for the runtime beside the link they were called by.
//
//     node test/helpers/link-sweep.mjs <root>     one "bin/<command>:<line>: <text>" per hit
//
// install.sh puts a LINK to every command in ~/.local/bin, so BASH_SOURCE and $0 name the link. A
// command that takes its folder from either and climbs out of it (../lib, ../hooks, ../mods,
// ../web) looks in ~/.local/lib, where there is nothing. Called by its full path the same file
// works, which is how every row of a suite that says "$ROOT/bin/<command>" passes over it. The
// command has to follow the link first:
//
//     src="${BASH_SOURCE[0]}"
//     while [ -L "$src" ]; do t="$(readlink "$src")"; case … esac; done
//
// What is asked is every shell command in install.sh's CF_BINS. A value taken from BASH_SOURCE or
// $0 is UNFOLLOWED, and so is every value made from one; a `while [ -L "$v" ]` loop that calls
// readlink makes $v followed. A line that holds an unfollowed value and a `/..` is a hit. Any
// `/..`, not only the four folders above: `REPO="$(cd "$BIN_DIR/.." && pwd)"` and then
// "$REPO/lib" is the same fault with the two halves on different lines.
//   NOT A HIT: "$(dirname "$0")/fleet-tab". A neighbour in the same folder is linked too.
//
// Read line by line, comments dropped and single-quoted text dropped (an awk program's $0 is not
// the shell's). A lone quote on a line opens or closes a program of several lines, and what stands
// after a closing one is shell again, so the rest of that line is read. The file is read twice, because a function may use a variable that is only given
// its value further down.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../../lib/is-main.mjs';

// The line without its comment and without what stands in single quotes. Inside double quotes a
// `'` is a character and a `#` is no comment, but "$( … )" starts afresh, so this keeps a stack.
export function code(line) {
  const st = [];
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i], top = st[st.length - 1];
    if (c === '\\') { out += c + (line[++i] ?? ''); continue; }
    if (c === '$' && (line[i + 1] === '(' || line[i + 1] === '{')) { st.push(line[i + 1]); out += c + line[++i]; continue; }
    if (c === '"') { if (top === '"') st.pop(); else st.push('"'); out += c; continue; }
    if (top !== '"') {
      if (c === "'" && top !== '{') { const e = line.indexOf("'", i + 1); if (e > 0) i = e; out += "''"; continue; }
      if (c === '#' && top !== '{' && (i === 0 || /[\s;&|(]/.test(line[i - 1]))) break;
      if ((c === ')' && top === '(') || (c === '}' && top === '{')) st.pop();
    }
    out += c;
  }
  return out;
}

// Where the word that starts at i ends: the first blank or operator outside quotes and $( ).
function wordEnd(s, i) {
  const st = [];
  for (; i < s.length; i++) {
    const c = s[i], top = st[st.length - 1];
    if (c === '\\') { i++; continue; }
    if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) { st.push(s[++i]); continue; }
    if (c === '"') { if (top === '"') st.pop(); else st.push('"'); continue; }
    if ((c === ')' && top === '(') || (c === '}' && top === '{')) { st.pop(); continue; }
    if (!st.length && /[\s;&|)]/.test(c)) break;
  }
  return i;
}

const SELF = /\$\{?BASH_SOURCE\b|\$0(?!\d)|\$\{0[}%#]/;
const ASSIGN = /(?:^|[\s;&|({])([A-Za-z_]\w*)=/g;

export function unfollowed(text) {
  const lines = text.split('\n').map(code);
  const vars = new Map();                                    // name -> true while it is unfollowed
  const taken = (s) => SELF.test(s) || [...s.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some((m) => vars.get(m[1]));
  let hits = [];
  for (let pass = 0; pass < 2; pass++) {
    hits = [];
    for (let i = 0; i < lines.length; i++) {
      const loop = /\bwhile\s+\[\[?\s+-[Lh]\s+"?\$\{?([A-Za-z_]\w*)\}?"?\s+\]/.exec(lines[i]);
      if (loop) {
        let end = i;
        while (end < lines.length - 1 && !/\bdone\b/.test(lines[end])) end++;
        if (lines.slice(i, end + 1).some((l) => /\breadlink\b/.test(l))) { vars.set(loop[1], false); i = end; continue; }
      }
      if (/\/\.\.(?![\w.])/.test(lines[i]) && taken(lines[i])) hits.push(i + 1);
      for (const m of lines[i].matchAll(ASSIGN)) {
        const at = m.index + m[0].length;
        vars.set(m[1], taken(lines[i].slice(at, wordEnd(lines[i], at))));
      }
    }
  }
  return hits;
}

export function linked(root) {
  const m = /^CF_BINS=\(([^)]*)\)/m.exec(fs.readFileSync(path.join(root, 'install.sh'), 'utf8'));
  return m ? m[1].split(/\s+/).filter(Boolean) : [];
}

if (isMain(import.meta.url)) {
  const root = process.argv[2] || '.';
  const names = linked(root);
  let read = 0;
  for (const name of names) {
    let text; try { text = fs.readFileSync(path.join(root, 'bin', name), 'utf8'); } catch { continue; }
    if (!/^#!.*\b(ba)?sh\b/.test(text)) continue;            // node resolves an import by the real path
    read++;
    const src = text.split('\n');
    for (const n of unfollowed(text)) console.log(`bin/${name}:${n}: ${src[n - 1].trim()}`);
  }
  // A sweep that read nothing finds nothing, and that must not look like a clean tree.
  if (!read) { console.error('link-sweep: install.sh names no shell command that is in bin/'); process.exit(2); }
}
