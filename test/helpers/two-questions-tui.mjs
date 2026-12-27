#!/usr/bin/env node
// A pane that asks, and asks again, for test/helpers/one-key-check.mjs: real captures, answered the way the
// real thing was measured to be. node two-questions-tui.mjs <capture> <log> '<json>'
//   then     what stands there after an answer that is not a No: [from, to] in the same capture for the next
//            question, {"file": "..."} for another capture, "same" for the same question again; none by default
//   delay    ms from the answer to that next question          grace  ms a new question ignores its keys
//   on       the answer the first question has under its highlight, when somebody moved it there
//   moves    numbers that only move the highlight ("3" on a plan opens a line to write in)
//   deaf     numbers that do nothing            dies   the program ends at its first key
//   over     words over the question ("Send or clear your message to answer"), when it comes over typed text
// The log has a line for each answer: which question, which option, and the key that gave it.
import fs from 'node:fs';
const [file, log, json = '{}'] = process.argv.slice(2);
const o = { delay: 0, grace: 0, moves: [], deaf: [], ...JSON.parse(json) };
const say = (l) => fs.appendFileSync(log, l + '\n');
const NUM = /^\s*(?:[❯›>]\s*)?(\d+)\.\s+(.*)$/, GLYPH = /^(\s*)([❯›>])(?=\s*\d+\.\s)/;
let text = fs.readFileSync(file, 'utf8').replace(/\n+$/, ''), q = 1, on = '', born = 0, typed = '';
// The answers: the last run of numbers on the capture that counts down to 1, whatever wraps between them.
const answers = () => { const out = []; for (const [i, l] of [...text.split('\n').entries()].reverse()) { const m = NUM.exec(l); if (!m || (out.length && Number(m[1]) !== Number(out[0].n) - 1)) continue; out.unshift({ i, n: m[1], label: m[2] }); if (m[1] === '1') break; } return out; };
const numbers = () => answers().map(a => a.n);
const marked = () => { const ls = text.split('\n'); for (const a of answers()) { const m = GLYPH.exec(ls[a.i]); if (m) return { n: a.n, col: m[1].length, glyph: m[2] }; } return { n: '', col: 0, glyph: '' }; };
const label = (n) => answers().find(a => a.n === n)?.label || '';
const paint = () => { const ls = text.split('\n'), m = marked();
  if (live && m.n && on !== m.n) for (const a of answers()) { const l = [...ls[a.i]]; if (a.n === m.n || a.n === on) l[m.col] = a.n === on ? m.glyph : ' '; ls[a.i] = l.join(''); }
  process.stdout.write('\x1b[2J\x1b[H' + (ls.join('\n') + (typed && !live ? `\n❯ ${typed}` : '')).split('\n').slice(-(process.stdout.rows || 40)).join('\r\n')); };
let live = true;
const start = () => { on = q === 1 && o.on || marked().n; born = Date.now(); live = true; paint(); };
const answer = (n, by) => { say(`${q}: ${n || 'highlighted'} by ${by}`); const no = /^No\b/.test(label(n)); live = false; process.stdout.write('\x1b[2J\x1b[H');
  if (no || !o.then || q > 1) return;
  q = 2; setTimeout(() => { if (o.then.file) text = fs.readFileSync(o.then.file, 'utf8').replace(/\n+$/, ''); else if (Array.isArray(o.then)) text = text.split(o.then[0]).join(o.then[1]); start(); }, o.delay); };
process.stdin.setRawMode?.(true);
process.stdin.on('data', (b) => { for (const k of b.toString('utf8').match(/\x1b\[[AB]|[\s\S]/g) || []) {
  if (o.dies) process.exit(0);
  if (o.box) { if (k === '\r') { say(`sent: ${typed}`); typed = ''; } else { typed += k; if (typed.length === 1 && o.then) setTimeout(() => { text = fs.readFileSync(o.then.file, 'utf8').replace(/\n+$/, '') + (o.over ? `\n  ${o.over}` : ''); start(); }, o.delay); } continue; }
  if (!live || Date.now() - born < (q > 1 ? o.grace : 0)) { say(`ignored ${JSON.stringify(k)}`); continue; }
  if (k === '\r') { answer(on, 'Enter'); continue; }
  if (k === '\x1b') { answer('', 'Escape'); continue; }
  const all = numbers(), i = all.indexOf(on);
  if (k === '\x1b[B' || k === '\x1b[A') { on = all[Math.max(0, Math.min(all.length - 1, i + (k.endsWith('B') ? 1 : -1)))]; paint(); continue; }
  if (!all.includes(k) || o.deaf.includes(k)) { say(`nothing for ${k}`); continue; }
  if (o.moves.includes(k)) { on = k; paint(); continue; }
  answer(k, 'its number');
} });
if (o.box) { live = false; paint(); } else start();
setInterval(() => {}, 60000);
