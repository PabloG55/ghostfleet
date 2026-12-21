#!/usr/bin/env node
// test/helpers/bare-wait-sweep.mjs — shell waits that can wait on something they never started.
//
//     node test/helpers/bare-wait-sweep.mjs <file>...     one "<file>:<line>: <why>: <text>" per hit
//
// Two shapes, both a wait whose end depends on a process the line does not name:
//
//   A BARE `wait` (no pid, no jobspec) waits for EVERY background job of the shell, not the ones
//   the line above it started. In test/run.sh the preamble starts a watcher that lives as long as
//   the run (test/helpers/real-claude-watch.mjs, only where a real claude is installed), so one
//   bare `wait` in a group made the run wait on itself: silent for 13 hours after 2027 passing
//   rows, on every developer machine, and never on CI, which has no claude and so no watcher.
//   `wait -n` with no ids is the same question asked of the same set. Name the pids: collect `$!`
//   as each job starts and `wait $pids`.
//
//   A `while`/`until` LOOP ON `pgrep -f` OR `ps | grep` matches by command line, and the shell
//   running the loop has the pattern on ITS command line whenever it was started as `bash -c` /
//   `zsh -c` with the loop in its text, which is how an agent's tool runs a command. The loop
//   then finds itself on every pass and never ends. Poll the pid you started (`kill -0 "$pid"`).
//
// What is swept is executable text: a comment is dropped, and quoted text is masked before the
// match, so a wait inside `sh -c '...; wait'` (a nested shell, whose only jobs are its own) and a
// description of the bad shape in prose are not counted. Quote state is per line on purpose: this
// suite holds hundreds of heredocs of JS and prose whose apostrophes would flip a cross-line state
// and blind the sweep for pages at a time.
import fs from 'node:fs';
import { isMain } from '../../lib/is-main.mjs';

// Replace the inside of every quoted span with `x` (keeping the quotes, so `wait "$p"` still has
// an argument) and drop an unquoted comment.
export function mask(line) {
  let out = '', q = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '\\' && q === '"' && i + 1 < line.length) { out += 'xx'; i++; continue; }
      if (c === q) { q = ''; out += c; } else out += 'x';
      continue;
    }
    if (c === '\\' && i + 1 < line.length) { out += c + line[++i]; continue; }
    if (c === "'" || c === '"') { q = c; out += c; continue; }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(line[i - 1]))) break;
    out += c;
  }
  return out;
}

// A word that can start a command: line start, after an operator, or after a keyword.
const WAIT = /(?:^|[;&|({]|\b(?:then|do|else|elif|time)\b)\s*(?:!\s*)?wait(?=$|[\s;&|)}])([^;&|)}]*)/g;
const REDIR = /^(?:\d*[<>]{1,2}&?\S*|&>\S*|[<>]+)$/;
export function bareWaits(code) {
  const hits = [];
  for (const m of code.matchAll(WAIT)) {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    const ids = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (REDIR.test(a)) { if (/^\d*[<>]{1,2}&?$/.test(a)) k++; continue; }   // `2> /dev/null`
      if (a === '-p') { k++; continue; }                                       // `-p VAR` names no job
      if (/^-[nf]+$/.test(a)) continue;
      ids.push(a);
    }
    if (!ids.length) hits.push(m[0].trim());
  }
  return hits;
}

const SELF_MATCH = /\b(?:while|until)\b(?:(?!\b(?:do)\b).)*?(?:\bpgrep\b(?:\s+-\w+)*?\s+-\w*f|\bps\b[^|]*\|\s*grep\b)/;
export function selfMatchLoop(code) { return SELF_MATCH.test(code); }

export function sweep(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const code = mask(line);
    if (bareWaits(code).length) out.push({ line: i + 1, why: 'a bare wait waits on every job of the shell, not the ones it started', text: line.trim() });
    if (selfMatchLoop(code)) out.push({ line: i + 1, why: 'a loop on pgrep -f / ps | grep can match its own command line', text: line.trim() });
  });
  return out;
}

if (isMain(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: bare-wait-sweep.mjs <file>...'); process.exit(2); }
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { console.log(`${f}:0: unreadable: ${e.code}`); continue; }
    for (const h of sweep(text)) console.log(`${f}:${h.line}: ${h.why}: ${h.text}`);
  }
}
