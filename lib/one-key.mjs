// lib/one-key.mjs: may a second key follow the first one into this pane?
//
// AN ENTER BEHIND A NUMBER CAN ANSWER A QUESTION NOBODY HAS READ. Claude Code's permission question takes
// the number by itself, and so does codex's: the Enter sent after it goes to whatever stands there next.
// Two calls of one turn that both ask put the second question there at once, with its highlight on Yes.
//   Measured, two harmless commands in one turn, a throwaway session of each:
//     claude 2.1.354   the second question is drawn about 50 ms after the "1" and takes keys from about
//                      0.15 s later. An Enter 200 ms or more behind the "1" ran the second command, unread.
//                      bin/fleet-answer left 9 ms between the two on a quiet machine, so it did not show;
//                      with each tmux call 0.2 s slower it ran the second command five times in five.
//     codex 0.170      the second question is there within 10 ms and takes keys at once: 9 ms was enough.
//   After a No neither can: it ends the turn. And one choice draws the same question again, the way to
// see a workflow's script: the Enter behind its number said "Yes, run it".
//
// SO THE NUMBER GOES ALONE, and an Enter follows only when the pane, read again, still shows the same
// question with that answer under the highlight. The same question is the same fingerprint
// (lib/permission-dialog.mjs), never only the same shape. Three things need that Enter still:
//     - an answer whose number only opens a line to write in ("Tell Claude what to change", on a plan);
//     - codex's question whether to trust a folder, whose "1" does nothing (measured, 0.170);
//     - a menu nobody has measured, which may only move its highlight.
// Two equal commands asked one after the other have one fingerprint, and the highlight of a new question
// opens on its first answer. So for the two agents whose permission questions are measured, an Enter goes
// only where the number MOVED the highlight, and never onto the first answer.
import { execFileSync } from 'node:child_process';
import { fingerprint, promptOn } from './permission-dialog.mjs';
import { isMain } from './is-main.mjs';

const MEASURED = new Set(['claude', 'codex']);
const MARKED = /^\s*[❯›>]\s*(\d+)\.\s/;
// What Claude says over a question that came up while its input box held words: the next Enter sends the words.
const BOX_FIRST = /Send or clear your message to answer/;
// Where cursor's Escape leads. An Enter there is the second half of its No (lib/permission-dialog.mjs cursor()).
const CURSOR_LINE = /^\s*→\s*Tell the agent what to do instead/m;
// Keys that move within a question and answer nothing.
const MOVES = new Set(['up', 'down', 'left', 'right', 'tab', 'btab', 's-tab', 'home', 'end', 'ppage', 'npage', 'pageup', 'pagedown']);

function highlighted(p) {
  if (p.selected) return String(p.selected);
  for (const l of String(p.text || '').split('\n').reverse()) {
    const m = MARKED.exec(l);
    if (m && p.options.some(o => o.n === m[1])) return m[1];
  }
  return '';
}
// WHAT THE PANE ASKS, and how this text would answer it:
//   none    nothing is asked: the text goes into the input box, and Enter sends it
//   typing  a picker's own line to write in: Enter hands the words over
//   alone   a number of a permission question that is known to take it by itself
//   number  a number of any other numbered menu
//   text    anything else: no Enter makes it an answer, it would take whatever is highlighted
// A picker is named by its question and step, not by its fingerprint: the words typed into its line are
// one of its labels, and the line under the highlight is part of the print.
export function asked(pane, text = '') {
  const p = promptOn(pane);
  if (!p) return { id: '', on: '', way: 'none', first: '' };
  const t = String(text).trim(), nums = p.unnumbered ? [] : (p.options || []).map(o => o.n).filter(Boolean);
  const id = p.kind === 'question'
    ? 'q' + fingerprint({ kind: 'question', tool: '', command: '', question: p.question, options: [], text: `${p.tab}/${p.submit}` })
    : fingerprint(p);
  const way = p.kind === 'question' && p.typing ? 'typing' : !nums.includes(t) || p.kind === 'question' ? 'text'
    : p.kind === 'permission' && MEASURED.has(p.agent) ? 'alone' : 'number';
  return { id, on: highlighted(p), way, first: nums[0] || '' };
}
// One reading of the pane after the text went in:
//   enter  the Enter is wanted here          stands  only once it has stood like this for a while
//   gone   another screen: the text answered its question, or somebody did
//   same   the question is still there and says nothing about the text
export function reading(pane, was, text) {
  const now = asked(pane, text), t = String(text).trim();
  if (was.way === 'none') return now.way === 'none' || BOX_FIRST.test(String(pane).replace(/\s+/g, ' ')) ? 'enter' : 'gone';
  if (now.id !== was.id) return 'gone';
  if (was.way === 'typing') return now.way === 'typing' ? 'enter' : 'same';
  if (was.way === 'text' || now.on !== t) return 'same';
  if (was.way === 'alone') return was.on !== t && t !== was.first ? 'enter' : 'same';
  return was.on !== t ? 'enter' : 'stands';
}

const nap = (ms) => new Promise(r => setTimeout(r, ms));
export const STANDS_MS = 1500, WAIT_MS = 3000, TEXT_MS = 1000, EVERY_MS = 100;
// WATCH THE PANE UNTIL IT SAYS WHICH. `read` gives the pane, or null when it cannot be read.
//   enter   press it now          taken   the question is gone, and no Enter goes behind the text
//   came    a question came up while the text was being typed into the input box
//   unsure  the same question is still there: whether the text was taken is not known
//   unread  the pane could not be read
// A highlight that moved is believed on the second reading, so a menu caught between two drawings is not.
export async function settle(read, was, text, { clock = Date.now, sleep = nap } = {}) {
  const t0 = clock(), wait = was.way === 'text' ? TEXT_MS : WAIT_MS;
  let last = '', since = 0;
  for (;;) {
    const pane = await read(), at = clock();
    if (pane == null) return 'unread';
    const now = reading(pane, was, text);
    if (now === 'gone') return was.way === 'none' ? 'came' : 'taken';
    if (now === 'enter' && (last === 'enter' || was.way === 'none' || was.way === 'typing')) return 'enter';
    if (now !== last) since = at;
    if (now === 'stands' && at - since >= STANDS_MS) return 'enter';
    if (at - t0 >= wait && now !== 'stands' && now !== 'enter') return 'unsure';
    last = now;
    await sleep(EVERY_MS);
  }
}
// THE SAME FOR KEYS SENT BY NAME (--key Down --key Enter): may the next one go after `key`? An arrow answers
// nothing, so the question must only still be the one it was. Enter, Escape or a character may have answered
// it, so the pane is given time to change, and once it has, nothing follows but the Enter cursor's No ends with.
export async function mayFollow(read, was, key, { clock = Date.now, sleep = nap } = {}) {
  const t0 = clock();
  for (;;) {
    const pane = await read();
    if (pane == null) return false;
    const now = asked(pane);
    if (!was.id) return !now.id || BOX_FIRST.test(String(pane).replace(/\s+/g, ' '));
    if (now.id !== was.id) return !now.id && CURSOR_LINE.test(pane);
    if (MOVES.has(String(key).toLowerCase())) return true;
    if (clock() - t0 >= STANDS_MS) return false;
    await sleep(EVERY_MS);
  }
}

// For bin/fleet-answer:
//   --asked [--text T] < pane                            "<id> <highlighted> <way> <first>", "-" for nothing
//   --settle <sock> <session> --was "<that line>" --text T   one word of settle()'s
//   --follow <sock> <session> --was "<that line>" --key K     exit 0 when the next key may go
if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2), arg = (k) => { const i = rest.indexOf(k); return i < 0 ? '' : rest[i + 1] ?? ''; };
  const [sock, session] = rest;
  const read = () => { try { return execFileSync('tmux', ['-L', sock, 'capture-pane', '-p', '-t', session], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const was = () => { const [id, on, way, first] = arg('--was').split(' ').map(x => (x === '-' ? '' : x ?? '')); return { id, on, way, first }; };
  if (verb === '--asked') {
    let pane = ''; process.stdin.setEncoding('utf8'); for await (const c of process.stdin) pane += c;
    const a = asked(pane, arg('--text')); process.stdout.write([a.id, a.on, a.way, a.first].map(x => x || '-').join(' ') + '\n');
  } else if (verb === '--settle') process.stdout.write(await settle(read, was(), arg('--text')) + '\n');
  else if (verb === '--follow') process.exitCode = await mayFollow(read, was(), arg('--key')) ? 0 : 1;
}
