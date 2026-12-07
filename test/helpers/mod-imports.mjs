// test/helpers/mod-imports.mjs — every module specifier in a Claude Code mod's folder that
// reaches OUTSIDE that folder.
//
//   node test/helpers/mod-imports.mjs <mod dir>          one line per offender, exit 1 if any
//   node test/helpers/mod-imports.mjs --list <mod dir>   every specifier it read, offending or not
//
// WHY. Claude Code loads a mod's hooks module only if every file it imports is inside the mod's
// folder, and a mod that does not load runs NOTHING: no hook, no band, no state in the status
// record. One import of `../../../lib/…` in a hooks file did exactly that, and nothing said so.
// Sessions that were already running kept the mod they had loaded, every session started after
// the deploy had none, and the suite stayed green because CI has no claude to load the mod with.
// This reads the files instead of asking the engine, so it runs wherever node does.
//
// WHAT COUNTS. Every `import … from '…'`, `import '…'`, `export … from '…'`, `import('…')` and
// `require('…')`, in code. A specifier in a comment, a string, a template's text or a regex is
// not code and is not read, which is why this is a small lexer and not a grep: the mod has prose
// that says `from "…"` in a comment and a JXA script that calls `ObjC.import('Cocoa')` inside a
// template, and a grep reads both as imports. An offender is a specifier that:
//   - is relative or absolute and resolves to a path outside the folder, or
//   - names a package other than a node builtin and the engine's own `claude-code`, because a
//     package resolves through a node_modules, and the mod's folder has none, or
//   - cannot be read without running the code: `import(x)`. The one computed spelling this
//     resolves is `import(new URL('<literal>', import.meta.url)…)`, which is how a file gets
//     reached by path while reading as a plain URL; it is resolved like a relative specifier.
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';

const EXT = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/;
// After one of these, a `/` starts a regex; after anything else it divides.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await']);

// Tokens of one file: {t: 'id'|'str'|'punc'|'other', v, line}. Comments, template text and
// regexes are consumed and dropped; a template's `${…}` is lexed as code.
export function tokens(src) {
  const out = [];
  let i = 0, line = 1;
  const n = src.length;
  const prevSig = () => out[out.length - 1];
  const regexAllowed = () => {
    const p = prevSig();
    if (!p) return true;
    if (p.t === 'punc') return !(p.v === ')' || p.v === ']' || p.v === '}');
    if (p.t === 'id') return REGEX_AFTER_WORD.has(p.v);
    return false;
  };
  const count = (a, b) => { for (let k = a; k < b; k++) if (src[k] === '\n') line++; };
  // A string body from just after its quote; returns the index after the closing quote.
  const str = (q) => {
    let v = '', k = i + 1;
    while (k < n && src[k] !== q) {
      if (src[k] === '\\') { v += src[k + 1] ?? ''; k += 2; continue; }
      if (src[k] === '\n') break;
      v += src[k++];
    }
    return { v, end: k + 1 };
  };
  // Code until the `}` that closes a template's `${`, pushing its tokens; returns that index.
  const code = (stopAtBrace) => {
    let depth = 0;
    while (i < n) {
      const c = src[i], d = src[i + 1];
      if (c === '\n') { line++; i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿') { i++; continue; }
      if (i === 0 && c === '#' && d === '!') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
      if (c === '/' && d === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
      if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; count(i, end); i = end; continue; }
      if (c === '"' || c === "'") { const at = line; const s = str(c); out.push({ t: 'str', v: s.v, line: at }); count(i, s.end); i = s.end; continue; }
      if (c === '`') { template(); continue; }
      if (c === '/' && regexAllowed()) {
        let k = i + 1, cls = false;
        while (k < n && src[k] !== '\n') {
          if (src[k] === '\\') { k += 2; continue; }
          if (cls) { if (src[k] === ']') cls = false; }
          else if (src[k] === '[') cls = true;
          else if (src[k] === '/') break;
          k++;
        }
        k++;
        while (k < n && /[A-Za-z]/.test(src[k])) k++;
        out.push({ t: 'other', v: 'regex', line });
        i = k; continue;
      }
      if (/[A-Za-z_$\u0080-￿]/.test(c)) {
        let k = i + 1;
        while (k < n && /[\w$\u0080-￿]/.test(src[k])) k++;
        out.push({ t: 'id', v: src.slice(i, k), line }); i = k; continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(d))) {
        let k = i + 1;
        while (k < n && /[\w.]/.test(src[k])) k++;
        out.push({ t: 'other', v: 'number', line }); i = k; continue;
      }
      if (c === '.' && d === '.' && src[i + 2] === '.') { out.push({ t: 'punc', v: '...', line }); i += 3; continue; }
      if (c === '{') depth++;
      if (c === '}') { if (stopAtBrace && depth === 0) { i++; return; } depth--; }
      out.push({ t: 'punc', v: c, line }); i++;
    }
  };
  const template = () => {
    i++;
    while (i < n) {
      const c = src[i];
      if (c === '\\') { if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '`') { i++; out.push({ t: 'other', v: 'template', line }); return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; code(true); continue; }
      if (c === '\n') line++;
      i++;
    }
  };
  code(false);
  return out;
}

// Every specifier one file's code names: {spec, line, how} — `how` is static, dynamic, require,
// url (import(new URL(…))) or computed (no literal to read; spec is '').
export function specifiers(src) {
  const T = tokens(src), out = [];
  const at = (k) => T[k] || { t: 'eof', v: '' };
  // `x.import(…)` and `x?.import(…)` are calls, not imports (`?.` lexes as `?` then `.`).
  const member = (k) => k > 0 && T[k - 1].t === 'punc' && T[k - 1].v === '.';
  for (let k = 0; k < T.length; k++) {
    const tk = T[k];
    if (tk.t !== 'id' || member(k)) continue;
    if (tk.v === 'import') {
      const nx = at(k + 1);
      if (nx.t === 'punc' && nx.v === '.') continue;                        // import.meta
      if (nx.t === 'str') { out.push({ spec: nx.v, line: tk.line, how: 'static' }); continue; }
      if (nx.t === 'punc' && nx.v === '(') {
        const a = at(k + 2), b = at(k + 3);
        if (a.t === 'str' && b.t === 'punc' && (b.v === ')' || b.v === ',')) { out.push({ spec: a.v, line: tk.line, how: 'dynamic' }); continue; }
        // import(new URL('<literal>', import.meta.url)…)
        const u = [at(k + 2), at(k + 3), at(k + 4), at(k + 5), at(k + 6), at(k + 7), at(k + 8), at(k + 9), at(k + 10), at(k + 11)];
        if (u[0].v === 'new' && u[1].v === 'URL' && u[2].v === '(' && u[3].t === 'str' && u[4].v === ','
            && u[5].v === 'import' && u[6].v === '.' && u[7].v === 'meta' && u[8].v === '.' && u[9].v === 'url') {
          out.push({ spec: u[3].v, line: tk.line, how: 'url' }); continue;
        }
        out.push({ spec: '', line: tk.line, how: 'computed' }); continue;
      }
      // import x from '…', import { a } from '…', import * as y from '…', import type … from '…'.
      // Anything else after the word (an object key `import:`) is not a statement.
      if (!(nx.t === 'id' || (nx.t === 'punc' && (nx.v === '{' || nx.v === '*')))) continue;
      for (let j = k + 1; j < T.length && j < k + 400; j++) {
        if (T[j].t === 'punc' && T[j].v === ';') break;
        if (T[j].t === 'id' && T[j].v === 'from' && at(j + 1).t === 'str') { out.push({ spec: at(j + 1).v, line: tk.line, how: 'static' }); k = j + 1; break; }
      }
      continue;
    }
    if (tk.v === 'export') {
      // export * from '…', export * as x from '…', export { a } from '…'
      let j = k + 1;
      if (at(j).v === 'type') j++;
      if (at(j).t === 'punc' && at(j).v === '*') {
        j++;
        if (at(j).v === 'as') j += 2;
      } else if (at(j).t === 'punc' && at(j).v === '{') {
        while (j < T.length && !(T[j].t === 'punc' && T[j].v === '}')) j++;
        j++;
      } else continue;
      if (at(j).v === 'from' && at(j + 1).t === 'str') out.push({ spec: at(j + 1).v, line: tk.line, how: 'static' });
      continue;
    }
    if (tk.v === 'require' && at(k + 1).t === 'punc' && at(k + 1).v === '(') {
      const a = at(k + 2), b = at(k + 3);
      if (a.t === 'str' && b.t === 'punc' && b.v === ')') out.push({ spec: a.v, line: tk.line, how: 'require' });
      else out.push({ spec: '', line: tk.line, how: 'computed' });
    }
  }
  return out;
}

// Why this specifier, in this file, reaches outside `root`, or '' when it does not.
export function outside(spec, how, file, root) {
  if (how === 'computed') return 'a specifier that is computed, so nothing can say where it leads';
  if (spec.startsWith('node:') || (isBuiltin(spec) && !spec.startsWith('.'))) return '';
  if (spec === 'claude-code' || spec.startsWith('claude-code/')) return '';
  let target;
  if (spec.startsWith('file:')) { try { target = new URL(spec).pathname; } catch { return 'a file: URL that does not parse'; } }
  else if (spec.startsWith('/')) target = spec;
  else if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') target = path.resolve(path.dirname(file), spec);
  else {
    const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    return fs.existsSync(path.join(root, 'node_modules', pkg)) ? '' : `a package, found through a node_modules outside the folder`;
  }
  const rel = path.relative(root, path.resolve(target));
  const out = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return out ? `resolves to ${path.resolve(target)}, outside ${root}` : '';
}

export function walk(root) {
  const files = [];
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (e.isFile() && EXT.test(e.name)) files.push(p);
    }
  };
  go(root);
  return files.sort();
}

export function sweep(root) {
  root = fs.realpathSync(root);
  const rows = [];
  for (const f of walk(root)) {
    for (const s of specifiers(fs.readFileSync(f, 'utf8'))) {
      rows.push({ file: path.relative(root, f), ...s, why: outside(s.spec, s.how, f, root) });
    }
  }
  return rows;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const list = args[0] === '--list';
  const root = list ? args[1] : args[0];
  if (!root) { console.error('usage: mod-imports.mjs [--list] <mod dir>'); process.exit(2); }
  const rows = sweep(root);
  if (list) {
    for (const r of rows) console.log(`${r.file}:${r.line}\t${r.how}\t${r.spec}`);
    process.exit(0);
  }
  const bad = rows.filter(r => r.why);
  for (const r of bad) console.log(`${r.file}:${r.line}: ${r.how} '${r.spec}' — ${r.why}`);
  process.exit(bad.length ? 1 : 0);
}
