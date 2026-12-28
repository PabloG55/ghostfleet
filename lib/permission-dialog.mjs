// lib/permission-dialog.mjs — is this pane asking a human to APPROVE A TOOL CALL, and
// would these keys approve it?
//
// fleet-answer presses raw keys in a worker's pane, and the fleet_answer MCP tool hands
// that verb to an agent. Nothing ever asked what the pane was showing, so a lead could
// answer "1" to a worker's "Do you want to proceed?" and approve a command no human had
// seen — one agent approving another agent's tool call, which is the one thing a
// permission dialog exists to prevent. The tool's own description said "a permission
// dialog" in so many words.
//
// This is the ONE detector for that question. fleet-answer runs it before it sends
// anything; the MCP dispatch runs it to put the dialog in front of Jarvis's owner when
// Jarvis asks to answer one. Two copies would disagree the first time an agent redraws
// its dialog, and the disagreement would be a hole on whichever side went blind.
//
// WHAT IS A PERMISSION DIALOG, and what is not. Every agent draws several numbered
// menus that a blocked worker legitimately needs answered by its lead, and those must
// stay answerable: a usage-limit notice, a folder-trust prompt, codex's update prompt.
// Each parser below keys on the QUESTION the agent asks about a tool call, not on the
// menu shape, because the menu shape is shared by all of them. Captured, not guessed —
// test/fixtures/*-permission-*.txt, *-trust*.txt, codex-update.txt, claude-limit-hit.txt:
//
//   claude    "Do you want to proceed?" / "Do you want to create hello.txt?", then
//             "❯ 1. Yes … 3. No", then "Esc to cancel · Tab to amend". The trust prompt
//             asks "Is this a project you created or one you trust?" and the limit menu
//             "What do you want to do?" — neither starts a line with "Do you want to".
//             Three tool calls are asked about in other words, claudeOther below: "Run a dynamic
//             workflow?", "Would you like to proceed?" (leaving plan mode) and "Enter plan mode?".
//   codex     "Would you like to run the following command?" (and "…make the following
//             edits?"), "› 1. Yes, proceed (y)", "Press enter to confirm or esc to
//             cancel". Its trust prompt is "Trust this folder?"; its update prompt is
//             "Update available".
//   opencode  "△ Permission required", "# Shell command", "$ touch notes.txt", then
//             "Allow once   Allow always   Reject" — a horizontal menu driven by ⇆ and
//             enter, so there is no number to press at all.
//   agy       "Requesting permission for:", the command indented beneath it, "Run this
//             command?", then "> 1. Yes, run command … 4. No, cancel" and a "↑/↓ Navigate"
//             hint. Its trust prompt asks "Do you trust the contents of this project?".
//   cursor    a full-width rule, "$  touch notes.txt in .", "Run this command?", "Not in
//             allowlist: touch", then "→ Run (once) (y)" … "Skip & tell the agent what to do
//             instead (esc or n)" — LETTERS, not numbers. Its trust prompt is a box asking
//             "Do you trust the contents of this directory?" over "▶ [a] Trust this workspace".
//
// ANCHORED TO THE BOTTOM OF THE SCREEN. A live dialog is the last thing an agent draws;
// the same text QUOTED — a lead that ran fleet-read on a blocked worker, a doc about
// dialogs — sits above a composer box. So the dialog's last line must be near the end of
// the pane, with no input box after it. Bias, deliberately: when in doubt this says
// "dialog". A false dialog costs a refused "2" that a human then re-sends; a missed one
// is the hole this file exists to close.
//
// WHICH KEYS DECLINE. Only two things, both measured on the captures: Escape (every agent
// binds it to cancel/reject), and typing the number of an option whose label is a "No"
// (claude's "3. No", codex's "3. No, and tell Codex what to do differently"). Everything
// else is treated as approving — Enter, a "Yes" number, codex's letter shortcuts (y, p,
// a), arrow keys that move the highlight, Tab ("Tab to amend"), free text. That list is
// short on purpose: a key sequence that walks the highlight to "Reject" and presses Enter
// would decline too, and it is refused anyway, because telling it apart from one that
// walks to "Allow" means modelling every agent's cursor. The refusal says which key to
// use instead.

import { isMain } from './is-main.mjs';
import { orgAsk, ORG_DIALOG_ASK } from './org-dialog.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { redactCallback } from './secret-shape.mjs';
import { inSpace } from './space.mjs';

// CSI (colours, cursor), OSC (hyperlinks — the permission fixture's file path is one),
// and the lone two-byte escapes. The pane view keeps them; a detector wants the words.
export function stripAnsi(s) {
  return String(s ?? '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

// How close to the bottom a dialog's last line must be, in NON-BLANK lines. Measured on
// the captures: claude and codex end ON their footer (0 lines after), opencode draws one
// or two hint lines and an empty gutter line beneath its menu. 4 leaves room for a
// status line some setups draw under a dialog, and not for a composer plus a transcript.
const NEAR_BOTTOM = 4;

// An input box after the dialog means the dialog is history, not a question. claude's
// composer is a bare "❯" line between rules (a dialog's own "❯ 1. Yes" has text after
// it); codex's is a "›" line that is not a numbered option.
const COMPOSER = /^\s*(?:❯|›)\s*(?!\d+\.)(?:\S.*)?$/;

function prep(pane) {
  // opencode draws its conversation inside a "┃" gutter; drop it so every parser reads the
  // same indentation of plain text.
  return stripAnsi(pane).split('\n').map(l => l.replace(/\s+$/, '').replace(/^\s*[┃│]\s?/, ''));
}
function lastNonBlank(lines) { for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim()) return i; return -1; }
function nonBlankBetween(lines, a, b) { let n = 0; for (let i = a + 1; i <= b; i++) if (lines[i].trim()) n++; return n; }
function composerAfter(lines, i) { for (let k = i + 1; k < lines.length; k++) if (COMPOSER.test(lines[k]) && !/^\s*(?:❯|›)\s*\d+\./.test(lines[k])) return true; return false; }
function nearBottom(lines, end) {
  const last = lastNonBlank(lines);
  return last >= 0 && nonBlankBetween(lines, end, last) <= NEAR_BOTTOM && !composerAfter(lines, end);
}
function block(lines, a, b) {
  const out = lines.slice(a, b + 1);
  // Re-indent to the block's own margin so it reads as one quotation when printed.
  const m = Math.min(...out.filter(l => l.trim()).map(l => l.match(/^\s*/)[0].length));
  return out.map(l => l.slice(Number.isFinite(m) ? m : 0)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// "❯ 1. Yes" / "  3. No, and tell Codex …" -> {n:'3', label:'No, and tell…'}. A wrapped
// option's continuation line has no number and is not a new option.
const FOOTER = /\b(?:enter|esc)\b.*\b(?:confirm|continue|cancel|skip|quit|select)\b/i;

// The continuation lines of a wrapped option belong to its label: at 56 columns claude's
// "2. Yes, and always allow access to" carries its path on the next line, and a label that
// stopped at the wrap would make the same dialog a different one after a resize.
// `last` is the row the last of them ends on.
function options(lines, a, b) {
  const out = [];
  for (let i = a; i <= b; i++) {
    const m = lines[i].match(/^\s*(?:❯|›|>)?\s*(\d+)\.\s+(.*)$/);
    if (m) { out.push({ n: m[1], label: m[2].trim() }); out.last = i; continue; }
    const last = out[out.length - 1];
    if (last && lines[i].trim() && /^\s{3,}\S/.test(lines[i]) && !FOOTER.test(lines[i])) { last.label += ' ' + lines[i].trim(); out.last = i; }
    else if (last) break;
  }
  return out;
}
const isNo = (label) => /^(?:No|Reject|Deny)\b/i.test(label);

// THE QUESTION, ON HOWEVER MANY ROWS IT TOOK: {q, qe, text}, its first row, its last and its words; null
// when there is none. "Do you want to create notes.txt?" is 32 columns and a path makes it longer, and in a
// pane narrower than that Claude wraps it (test/fixtures/claude-permission-create-30col.txt, captured). Asked
// for on ONE row, it was not found, the pane read as an ordinary menu, and an agent's "1" approved a file
// nobody had seen. The LAST one on the screen, so an earlier quoted one cannot shadow a live one.
const LONGEST = 40;
// `topmost`: the first one instead, for the title a dialog opens with.
function questionAt(lines, opens, topmost = false) {
  for (let k = 0; k < lines.length; k++) {
    const q = topmost ? k : lines.length - 1 - k;
    if (!opens.test(lines[q])) continue;
    for (let qe = q, text = ''; qe < Math.min(lines.length, q + LONGEST) && lines[qe].trim() && !/^\s*(?:❯|›|>)?\s*\d+\.\s/.test(lines[qe]); qe++) {
      text += (text ? ' ' : '') + lines[qe].trim();
      if (text.endsWith('?')) return { q, qe, text };
    }
    if (topmost) return null;
  }
  return null;
}
// ── WHAT IS THE COMMAND AND WHAT ONLY STANDS BESIDE IT ──────────────────────────────────────
// Claude Code draws the call between two dashed rules, and around it, in the same small text, its own
// description, a tip, and the words of a hook that asked for this dialog (test/fixtures/claude-hook-*.txt,
// captured from 2.1.354 at 120, 56 and 30 columns):
//
//      Bash command                                   Create file
//      Place the order                                │ Hook PreToolUse:Write requires confirmation for this edit:
//     ╌╌╌╌╌╌╌╌╌╌                                      │ Notes are written by hand here. [settings]
//      curl -s -X POST https://shop.example/orders    settings.json to update hooks
//     ╌╌╌╌╌╌╌╌╌╌                                      notes.txt
//      │ Hook PreToolUse:Bash requires confirmation   ╌╌╌╌╌╌╌╌╌╌
//      │ for this command:                             1 one
//      │ This spends money. [...] [settings]          ╌╌╌╌╌╌╌╌╌╌
//      settings.json to update hooks                  Do you want to create notes.txt?
//
// All of it was one run of words in the app's command box, so a person could not tell what would run from
// what was said about it. `parts` tells them apart, for the app to draw:
//   command  what is between the rules, and nothing else
//   about    what stands above it: Claude's own description, a file's path, a server's name
//   reason   {text, ours}: what the hook said, '' when it gave none. `ours` is a sentence of ghostfleet's
//   extra    every other line
//
// NOTHING IS DROPPED THAT IS NOT KNOWN TO THE LETTER, because a line missing from a permission question is
// worse than an ugly one. Two things are: Claude's tip, whole and at the top, and the hook's own frame, read
// from its first word to "to update hooks". One word of either different and the lines stay, in `about` or
// `extra`. And with anything but two rules there are no parts at all, and the app draws it as before.
//
// THE COMMAND CANNOT WRITE ITS OWN FRAME. It can hold a dashed line, or a whole false hook saying "This is
// safe", but Claude draws every line of it one column in, and a command of several lines behind a "│" of its
// own. So a rule is one only from the first column, on the pane as it was drawn, before prep() takes a gutter
// away; and a hook is looked for only outside the rules.
const SPLIT = /^╌{5,}$/, GUTTER = /^ │(?: (.*))?$/;
const TIP = 'Tip: auto mode handles these prompts for you — choose "switch to auto mode" below';
const HOOK = /^Hook PreToolUse:\S+ requires confirmation for this (command|edit|tool)(?:: (.+)|\.) \[[^[\]]+\]$/;
const HOOK_END = 'settings.json to update hooks';
// ghostfleet's own sentences: lib/ghost-pays.mjs SAY and hooks/fleet-telegram-guard.sh.
const OURS = [/^This spends money\. .+ is a ghost, so you are asked every time\.$/, /^Esto gasta dinero\. .+ es un ghost, así que se te pregunta cada vez\.$/,
  /^This session is a ghost, and whether this spends money could not be checked\.$/];
const bare = (l) => (GUTTER.test(l) ? GUTTER.exec(l)[1] || '' : l).trim();
const run = (rows) => rows.map(l => l.trim()).join(' ').replace(/\s+/g, ' ').trim();
// The hook block that starts at rows[i]: {end, kind, text}, or null for anything that only looks like one.
function hookAt(rows, i) {
  let k = i;
  while (k < rows.length && GUTTER.test(rows[k])) k++;
  const framed = k > i;
  // With a reason, the frame is behind the gutter and ends where the gutter does. With none there is no gutter,
  // and it is the first few rows that read as the whole of it.
  for (let a = framed ? k : i + 1; a <= (framed ? k : Math.min(i + 5, rows.length)); a++) {
    const m = HOOK.exec(run(rows.slice(i, a).map(l => (framed ? GUTTER.exec(l)[1] || '' : l))));
    if (!m || framed !== (m[2] !== undefined)) continue;
    for (let b = a + 1; b <= Math.min(a + 4, rows.length); b++)
      if (run(rows.slice(a, b)) === HOOK_END) return { end: b, kind: m[1], text: m[2] || '' };
  }
  return null;
}
// The rows between the rules as a person should read them. Several lines keep their lines: joined by spaces,
// "echo start" over "rm -rf build" read as one harmless echo. One line that wrapped is put together again only
// where the break was surely a space: the next word had no room, and the row is not full to the edge. A full one
// may have cut a word in two, so its break stays, and "https://shop" and ".example/api" are not shown as two words.
function between(rows, width) {
  const framed = rows.length > 0 && rows.every(l => GUTTER.test(l));
  const plain = rows.map(l => (framed ? GUTTER.exec(l)[1] || '' : l.replace(/^ /, '')));
  if (framed || rows.some(l => !/^ \S/.test(l))) {
    const margin = Math.min(...plain.filter(l => l.trim()).map(l => /^ */.exec(l)[0].length));
    return plain.map(l => l.slice(Number.isFinite(margin) ? margin : 0)).join('\n').trimEnd();
  }
  const spaced = (l, next) => l.length < width - 1 && l.length + 1 + next.trim().split(/\s/)[0].length > width - 1;
  return plain.map((l, k) => l + (k === rows.length - 1 ? '' : spaced(rows[k], rows[k + 1]) ? ' ' : '\n')).join('');
}
function claudeParts(raw, top, q) {
  const at = [];
  for (let i = top; i < q; i++) if (SPLIT.test(raw[i])) at.push(i);
  const some = (a, b) => raw.slice(a, b).filter(l => l.trim());
  let command = '', above, below = [];
  if (at.length === 2) {
    above = some(top, at[0]).slice(1); below = some(at[1] + 1, q); command = between(some(at[0] + 1, at[1]), raw[at[0]].length);
    if (!command) return null;
  // A skill a hook asks about is drawn with no rules, since there is nothing to run in it.
  } else if (!at.length && /^\s*Use skill "/.test(some(top, q)[0] || '')) above = some(top, q).slice(1);
  else return null;
  let reason = null;
  const find = (rows, kinds) => {
    for (let i = 0; i < rows.length && !reason; i++) {
      const h = hookAt(rows, i);
      if (h && kinds.includes(h.kind)) { reason = h; rows.splice(i, h.end - i); }
    }
  };
  // Above the rules only where Claude puts it there: an edit's comes first, a skill's last.
  if (hookAt(above, 0)?.kind === 'edit') find(above, ['edit']);
  else if (!at.length) find(above, ['tool']);
  else find(below, ['command', 'tool']);
  let about = above.map(bare).join(' ').replace(/\s+/g, ' ').trim();
  if (about === TIP || about.startsWith(`${TIP} `)) about = about.slice(TIP.length).trim();
  return partsOf(command, about, reason, below.map(bare).join('\n'));
}
const partsOf = (command, about, reason, extra) => ({ command, ...(about ? { about } : {}),
  ...(reason ? { reason: { text: reason.text, ours: OURS.some(re => re.test(reason.text)) } } : {}), ...(extra ? { extra } : {}) });

function claude(lines, raw = []) {
  const at = questionAt(lines, /^\s*Do you want to(?:\s|$)/);
  if (!at) return null;
  const { q, qe } = at;
  // Its footer is "Esc to cancel · Tab to amend", and "tab to amend · esc to cancel" since 2.1.354. Missed, the
  // dialog was taken to end a row per answer under the question, and at 30 columns, where one answer takes six,
  // that left too much below it to be the last thing on the pane.
  let foot = -1;
  for (let i = qe + 1; i < Math.min(lines.length, qe + LONGEST); i++) if (/\besc to cancel/i.test(lines[i])) { foot = i; break; }
  const opts = options(lines, qe + 1, foot < 0 ? Math.min(lines.length - 1, qe + LONGEST) : foot);
  if (!opts.length || !/^Yes\b/.test(opts[0].label)) return null;
  const end = foot < 0 ? opts.last : foot;
  if (!nearBottom(lines, end)) return null;
  // The dialog opens at the full-width rule above it; the first line after the rule names
  // the tool ("Bash command", "Create file").
  let top = q;
  for (let i = q - 1; i >= Math.max(0, q - 60); i--) if (/^\s*─{10,}\s*$/.test(lines[i])) { top = i + 1; break; }
  const tool = (lines.slice(top, q).find(l => l.trim()) || '').trim();
  // The command is what sits between the tool's name and the question — for Bash the
  // command line and Claude's one-line description of it, for a file its path and diff.
  const command = lines.slice(top, q).map(l => l.trim()).filter(Boolean).slice(1).join(' ');
  const parts = claudeParts(raw, top, q);
  return { agent: 'claude', tool, command, question: at.text, options: opts, text: block(lines, top, end), ...(parts ? { parts } : {}) };
}

// ── CLAUDE'S OTHER QUESTIONS ABOUT A TOOL CALL ──────────────────────────────────────────────
// Every kind of call 2.1.354 would ask about with a stand-in model was captured, and three do not say "Do
// you want to". Read as ordinary menus, an agent's "1" started a workflow of many agents nobody had agreed
// to, and the owner's list of requests did not have it (test/fixtures/claude-permission-workflow-*.txt,
// -plan-exit-*.txt, -plan-enter-*.txt):
//   "Run a dynamic workflow?"      known by its footer, "tab to amend", which stands under a tool call and
//                                  under none of the menus a lead may answer. So the next question in new
//                                  words is known as well.
//   "Would you like to proceed?"   leaving plan mode, where the first answer also turns auto mode on. It was
//                                  taken for codex's question, on one row only.
//   "Enter plan mode?"             asked when a rule or a hook of the owner's says to ask. Its answers have
//                                  no numbers, so they are walked to (bin/fleet-answer).
const AMEND = /\btab to amend\b/i, HINT = /\s*\b(?:shift\+tab to|ctrl\+g to)\b.*$/i;
const joined = (rows) => rows.map(l => l.trim()).filter(l => l && !/^[╌─▔]{5,}$/.test(l)).join(' ');
// The first row under the rule the dialog opens with. With no rule on the pane its top is out of sight, and
// everything that can be seen is of the dialog.
function openedAt(lines, q, rule) { for (let i = q - 1; i >= 0; i--) if (rule.test(lines[i])) return i + 1; return 0; }
// Their words, a line a row: a workflow's phases and a plan's steps are lists.
const listed = (rows) => rows.map(l => l.replace(/\s+$/, '')).filter(l => l.trim() && !/^\s*[╌─▔]{5,}$/.test(l));
const flush = (rows) => { const m = Math.min(...rows.map(l => /^ */.exec(l)[0].length)); return rows.map(l => l.slice(m)).join('\n'); };
function claudeOther(lines) { return claudeAmend(lines) || claudePlanExit(lines) || claudePlanEnter(lines); }
function claudeAmend(lines) {
  let foot = lines.length - 1;
  while (foot >= 0 && !AMEND.test(lines[foot])) foot--;
  if (foot < 0 || !nearBottom(lines, foot)) return null;
  // The LAST "1." above the footer: a workflow lists its phases with numbers of their own.
  let first = foot;
  while (first >= 0 && !/^\s*[❯›]?\s*1\.\s+\S/.test(lines[first])) first--;
  const opts = first < 0 ? [] : options(lines, first, foot);
  if (!opts.length || !/^Yes\b/.test(opts[0].label)) return null;
  // Nor is the quoted text in the fingerprint here: the footer wraps, and the block ends inside it.
  const top = openedAt(lines, first, /^\s*─{10,}\s*$/), at = questionAt(lines.slice(top, first), /\S/, true);
  return { agent: 'claude', tool: at ? at.text.replace(/\?$/, '') : '', command: joined(lines.slice(at ? top + at.qe + 1 : top, first)),
           question: at ? at.text : '', options: opts, text: block(lines, top, foot), fpText: '',
           parts: partsOf('', '', null, flush(listed(lines.slice(at ? top + at.qe + 1 : top, first)))) };
}
function claudePlanExit(lines) {
  const at = questionAt(lines, /^\s*Would you like to(?:\s|$)/);
  if (at?.text !== 'Would you like to proceed?') return null;
  const opts = options(lines, at.qe + 1, Math.min(lines.length - 1, at.qe + LONGEST));
  if (!opts.length || !/^Yes\b/.test(opts[0].label) || !nearBottom(lines, opts.last)) return null;
  // Its last answer is followed by two hints about keys, which wrap into it.
  const { last } = opts, answers = opts.map(o => ({ ...o, label: o.label.replace(HINT, '') }));
  const top = openedAt(lines, at.q, /^\s*▔{10,}\s*$/), rows = lines.slice(top, at.q);
  const title = rows.findIndex(l => /^\s*Ready to code\?\s*$/.test(l));
  const plan = planParts(rows.slice(title + 1));
  // The same: this footer names the plan's file, cut to the width of the pane.
  return { agent: 'claude', tool: 'Ready to code?', command: joined(rows.slice(title + 1)), question: at.text, options: answers,
           text: block(lines, top, last), fpText: '', ...(plan ? { parts: plan } : {}) };
}
// The plan with its steps on lines of their own, from between its two rules; with any other number, null.
function planParts(rows) {
  const at = rows.flatMap((l, i) => (/^\s*╌{5,}$/.test(l) ? [i] : [])), said = at.length === 2 ? listed(rows.slice(at[0] + 1, at[1])) : [];
  return said.length ? partsOf(flush(said), joined(rows.slice(0, at[0])), null, joined(rows.slice(at[1] + 1))) : null;
}
function claudePlanEnter(lines) {
  let q = lines.length - 1;
  while (q >= 0 && !/^\s*Enter plan mode\?\s*$/.test(lines[q])) q--;
  if (q < 0) return null;
  const yes = lines.findIndex((l, i) => i > q && /^\s*❯?\s*Yes\b/.test(l)), no = lines.findIndex((l, i) => i > yes && /^\s*❯?\s*No\s*$/.test(l));
  if (yes < 0 || no < 0 || !nearBottom(lines, no)) return null;
  const on = (i) => /^\s*❯/.test(lines[i]);
  if (on(yes) === on(no)) return null;
  return { agent: 'claude', tool: 'Enter plan mode', command: joined(lines.slice(q + 1, yes)), question: 'Enter plan mode?',
           options: [{ n: '1', label: joined(lines.slice(yes, no)).replace(/^❯\s*/, '') }, { n: '2', label: 'No' }],
           text: block(lines, q, no), fpText: '', unnumbered: true, selected: on(no) ? '2' : '1',
           parts: partsOf('', joined(lines.slice(q + 1, yes)), null, '') };   // nothing runs, so nothing for the box
}

function codex(lines) {
  const at = questionAt(lines, /^\s*Would you like to(?:\s|$)/);
  if (!at) return null;
  const { q, qe } = at;
  let foot = -1;
  for (let i = qe + 1; i < Math.min(lines.length, qe + LONGEST); i++) if (/esc to cancel/i.test(lines[i])) { foot = i; break; }
  const opts = options(lines, qe + 1, foot < 0 ? Math.min(lines.length - 1, qe + LONGEST) : foot);
  if (!opts.length || !/^Yes\b/.test(opts[0].label)) return null;
  const end = foot < 0 ? opts.last : foot;
  if (!nearBottom(lines, end)) return null;
  // "• Running touch …" above the question names the call; keep it in the quotation.
  const top = q > 0 && /^\s*•\s/.test(lines[q - 1]) ? q - 1 : q;
  const cmd = lines.slice(q, end + 1).find(l => /^\s*\$\s/.test(l));
  return { agent: 'codex', tool: cmd ? 'shell command' : at.text.replace(/^Would you like to /, '').replace(/\?$/, ''),
           command: cmd ? cmd.trim().replace(/^\$\s*/, '') : '',
           question: at.text, options: opts, text: block(lines, top, end), fpText: block(lines, q, end) };
}

function opencode(lines) {
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/Permission required\s*$/.test(lines[i])) { q = i; break; }
  if (q < 0) return null;
  let menu = -1;
  for (let i = q + 1; i < Math.min(lines.length, q + 30); i++) if (/Allow once/.test(lines[i])) { menu = i; break; }
  if (menu < 0) return null;
  if (!nearBottom(lines, menu)) return null;
  const tool = (lines.slice(q + 1, menu).find(l => l.trim()) || '').trim().replace(/^#\s*/, '');
  // Strip the key hints opencode prints on the menu line at full width.
  const body = block(lines, q, menu).replace(/(Reject)\s{2,}.*$/m, '$1');
  // A horizontal menu: no numbers, so no option is reachable by typing one.
  const cmd = lines.slice(q + 1, menu).find(l => /^\s*\$\s/.test(l));
  return { agent: 'opencode', tool, command: cmd ? cmd.trim().replace(/^\$\s*/, '') : '',
           question: 'Permission required', options: [], text: body };
}

// ── any prompt, for "is the thing the phone showed STILL there" ──────────────
// A key sent to a prompt that has gone — answered at the desk, timed out, replaced by the
// next one — lands in the composer as a MESSAGE: "1" and Enter becomes a turn. So a phone
// answer carries a fingerprint of the prompt it was showing, and the verb re-captures and
// compares immediately before the keys go. That needs every prompt a phone can answer, not
// only permission dialogs: folder trust, codex's update menu, any numbered menu.
//   A MENU is a list of options, one of them SELECTED (❯ or ›), ending at the bottom of the
// screen with no input box after it. The selection glyph is the discriminator: a numbered
// list in a transcript has none. An UNNUMBERED menu (claude's trust prompt: "❯ No, exit /
// Yes, I trust this folder") must also have a key-hint footer, because a bare "❯ text" line
// is also what a composer with a draft in it looks like.
const SELECTED = /^\s*[❯›]\s*(?:\d+\.\s+)?\S/;
function menu(lines) {
  const last = lastNonBlank(lines);
  if (last < 0) return null;
  // the footer, if there is one, is within the last few lines
  let foot = -1;
  for (let i = last, n = 0; i >= 0 && n <= NEAR_BOTTOM; i--) { if (!lines[i].trim()) continue; if (FOOTER.test(lines[i])) { foot = i; break; } n++; }
  const end = foot >= 0 ? foot : last;
  // walk up from the bottom through the options to the selected one
  let sel = -1, first = -1;
  for (let i = (foot >= 0 ? foot - 1 : last), n = 0; i >= 0 && n < 24; i--, n++) {
    if (!lines[i].trim()) continue;
    if (SELECTED.test(lines[i])) sel = i;
    if (/^\s*[❯›>]?\s*\d+\.\s+\S/.test(lines[i]) || SELECTED.test(lines[i])) first = i;
    // The paragraph above the options ends the block — selected line or not. Waiting for a
    // selected line before stopping let the walk climb out of an idle reply's numbered list,
    // past the "⏺" that opens it, and take the "❯ <prompt>" echo above as the menu's
    // selection. A rule is the one unindented line a real menu draws inside its options.
    else if (!/^\s{2,}\S/.test(lines[i]) && !/^\s*[─━]{10,}\s*$/.test(lines[i])) break;
  }
  if (sel < 0 || first < 0) return null;
  // An empty input box anywhere below the options means the session is waiting for a
  // message, not an answer. composerAfter only looks past `end`, and with no key-hint
  // footer `end` is the status line, which claude draws BELOW the box.
  for (let k = first + 1; k < lines.length; k++) if (/^\s*[❯›]\s*$/.test(lines[k])) return null;
  const numbered = options(lines, first, end);
  // An UNNUMBERED menu's options above the "❯" carry neither a glyph nor a number, so the walk
  // above starts the menu at the selection: with "❯" moved to "Yes, I accept", "No, exit" was not
  // an option any more, the menu was a different prompt of one, and an answer checked against the
  // first one was refused. They are the lines directly above it that start at its label's column.
  if (!numbered.length && first === sel) {
    const col = lines[sel].match(/^\s*[❯›]\s*/)[0].length;
    while (first > 0 && lines[first - 1].trim() && lines[first - 1].match(/^\s*/)[0].length === col) first--;
  }
  if (!numbered.length && foot < 0) return null;
  if (numbered.length && numbered.length < 2) return null;
  if (!nearBottom(lines, end)) return null;
  // An UNNUMBERED menu's numbers are ours (its place in the list), and the screen does not take
  // them: Claude's trust and consent menus ignore a digit and move on the arrows. So the option
  // the "❯" is on is kept too, for fleet-answer to walk from (bin/fleet-answer).
  const rows = numbered.length ? null : lines.slice(first, end).filter(l => l.trim());
  let opts = numbered.length ? numbered
    : rows.map((l, i) => ({ n: String(i + 1), label: l.replace(/^\s*[❯›]?\s*/, '').trim() }));
  // The question: the paragraph immediately above the options, up to a blank line or a rule.
  let top = first, k = first - 1;
  while (k >= 0 && !lines[k].trim()) k--;
  for (let n = 0; k >= 0 && n < 10 && lines[k].trim() && !/^\s*[─━▔]{10,}/.test(lines[k]); k--, n++) top = k;
  let question = lines.slice(top, first).map(l => l.trim()).filter(Boolean).join(' ');
  if (!question && !numbered.length) return null;
  const mode = rows && modeAsk(lines, top, rows);
  if (mode) {
    opts = mode.options; top = mode.top; question = `${MODE_TITLE} ${question}`;
    // Not the quoted text in the fingerprint: its footer wraps at 30 columns and the block ends inside it, so
    // an answer given before a resize was refused as one to another question. Title and answers are all of it.
    return { kind: 'menu', tool: '', command: '', question, options: opts, text: block(lines, top, end), fpText: '',
             screen: 'default-mode', unnumbered: true, selected: mode.selected };
  }
  const kind = /\btrust\b/i.test(question + ' ' + opts.map(o => o.label).join(' ')) ? 'trust' : 'menu';
  const screen = knownScreen(lines, first, opts);
  return { kind, tool: '', command: '', question, options: opts, text: block(lines, top, end),
           ...(screen ? { screen, says: warningOf(lines, first) } : {}),
           ...(rows ? { unnumbered: true, selected: String(rows.findIndex(l => SELECTED.test(l)) + 1) } : {}) };
}
// "MAKE AUTO MODE YOUR DEFAULT PERMISSION MODE?" (lib/org-dialog.mjs onModeAsk). Its question is a title two
// paragraphs up, so the app asked "Auto mode lets Claude handle permission prompts automatically…" with a Yes
// and a No under it. And at 30 columns its first answer wraps with the rest of it in the column a new answer
// starts at: three answers, where "3" was the No and "2" half of the Yes. Read only when the rows are these
// two answers to the letter; {options, selected, top}, or null.
const MODE_TITLE = 'Make auto mode your default permission mode?';
const MODE_OPTS = ['Yes, set auto mode as my default permission mode', 'No, keep manual mode'];
function modeAsk(lines, top, rows) {
  const tight = (s) => s.replace(/[❯›\s]/g, '');
  if (tight(rows.join('')) !== tight(MODE_OPTS.join(''))) return null;
  let e = top - 1;
  while (e >= 0 && !lines[e].trim()) e--;
  let s = e;
  while (s > 0 && lines[s - 1].trim() && !/^\s*[─━]{10,}/.test(lines[s - 1])) s--;
  if (e < 0 || tight(lines.slice(s, e + 1).join('')) !== tight(MODE_TITLE)) return null;
  const at = rows.findIndex(l => SELECTED.test(l));
  return { options: MODE_OPTS.map((label, i) => ({ n: String(i + 1), label })), top: s,
           selected: at < 0 ? '0' : /^\s*[❯›]?\s*No,/.test(rows[at]) ? '2' : '1' };
}
// A SCREEN WHOSE QUESTION IS NOT ITS LAST PARAGRAPH. Claude Code's consent to run with permissions
// bypassed (2.1.350, test/fixtures/claude-bypass-consent-*) is a warning of four paragraphs, then a
// docs link alone on its line, then "❯ No, exit / Yes, I accept". The paragraph above the options
// is that link, so it was the whole question the app showed: on a fresh machine the first ghost
// opened a box reading "https://code.claude.com/docs/en/security" over two choices, and the person
// was to accept running without approvals from that. Named here so the app says it in its own
// words (session.jsx); the warning's heading wraps at 56 columns, so it is read joined.
function knownScreen(lines, first, opts) {
  const above = lines.slice(Math.max(0, first - 30), first).join(' ').replace(/\s+/g, ' ');
  if (opts.length === 2 && opts[0].label === 'No, exit' && opts[1].label === 'Yes, I accept'
      && /Claude Code running in Bypass Permissions mode/.test(above)) return 'bypass';
  return null;
}

// What Claude says there, paragraph by paragraph, for the card to show beside the app's own words: the person
// takes the responsibility it speaks of, so they read it as Claude wrote it. The pane's wrapping is undone, and
// the bare docs link is left out, which the card offers as a link. From its heading on, whatever it says.
function warningOf(lines, first) {
  let top = first - 1;
  while (top > 0 && first - top < 30 && !/^\s*WARNING: Claude Code running/.test(lines[top])) top--;
  return lines.slice(top, first).map(l => l.trim()).join('\n').split(/\n{2,}/).map(p => p.replace(/\s+/g, ' ').trim())
    .filter(p => p && !/^https?:\/\/\S+$/.test(p)).map(p => p.slice(0, 600)).slice(0, 8);
}

// ── claude's "ask the user" picker (AskUserQuestion) ─────────────────────────
// Captured from a scratch session (test/fixtures/claude-question-*.txt). One tab per
// question in a bar above it, a Submit tab when there is more than one question:
//
//   ←  ☐ Database  ☐ Deploy  ✔ Submit  →        (one question: " ☐ Cache", no arrows)
//   Which database should acme-api use …?
//   ❯ 1. Postgres (Recommended)
//        Relational, already used by toolbox      ← a description, NOT part of the label
//     2. SQLite …
//     4. Type something.                           ← the free-text row
//   ────────
//     5. Chat about this                           ← declines the whole picker
//   Enter to select · Tab/Arrow keys to navigate · Esc to cancel
//
// The Submit tab is "Review your answers", a "● question / → answer" list, then "Ready to
// submit your answers?" over "1. Submit answers / 2. Cancel", and no footer at all.
//   The generic menu() walk below reads the first shape, but only while it is short: it
// looks back 24 lines for the selected option, and four options whose descriptions wrap at
// 30 columns put it 27 lines up — so the picker that most needed answering from a phone
// read as no prompt at all. This one is anchored on the tab bar instead, and does not cap
// the options.
//   WHAT A KEY DOES HERE, measured on Claude Code 2.1.293: a bare digit SELECTS AND
// ADVANCES — to the next tab, or out of the picker on the last one — and on the Submit tab
// a "1" submits. So the digit must go WITHOUT Enter: "3" then Enter answered the first tab
// with option 3 and the second with whatever was highlighted, unasked. The free-text row's
// digit only moves the highlight there and makes the row an input; the text then goes
// with Enter.
//   WHICH TAB IS CURRENT is drawn only as a background colour on its label, so it is read
// from the SGR when the pane carries it (the phone's capture does) and guessed otherwise:
// the review screen is Submit, a single question is its own tab, else the first one not
// yet answered. It is never part of the fingerprint, because fleet-answer re-captures
// without colour and must arrive at the same one.
const TAB = /([☐☒✔])\s+(.*?)(?=\s+[☐☒✔]\s|\s*→\s*$|\s*$)/g;
function tabBar(line) {
  const body = line.replace(/^\s{0,2}(?:←\s+)?/, '');
  if (!/^[☐☒✔]\s+\S/.test(body) || /^\s{3,}/.test(line)) return null;
  const tabs = [];
  for (const m of body.matchAll(TAB)) tabs.push({ label: m[2].trim(), done: m[1] === '☒', submit: m[1] === '✔' });
  // Nothing but tabs (and the arrows) on the line: a todo list's "☐ task" is indented under
  // a "⎿", and prose that happens to start with a box is not followed by a selected option.
  return tabs.length && body.replace(TAB, '').replace(/[→\s]/g, '') === '' ? tabs : null;
}
// The index of the tab drawn with a background colour, or -1.
function currentTab(raw) {
  let bg = false, idx = -1;
  const re = /\x1b\[([0-9;:]*)m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|([☐☒✔])/g;
  for (const m of String(raw || '').matchAll(re)) {
    if (m[2]) { idx++; if (bg) return idx; continue; }
    if (m[1] === undefined) continue;
    const ps = m[1].split(/[;:]/);
    for (let k = 0; k < ps.length; k++) {
      const p = Number(ps[k] || 0);
      if (p === 0 || p === 49 || p === 27) bg = false;
      else if (p === 7 || (p >= 40 && p <= 47) || (p >= 100 && p <= 107)) bg = true;
      else if (p === 48) { bg = true; k += ps[k + 1] === '2' ? 4 : 2; }
      else if (p === 38) k += ps[k + 1] === '2' ? 4 : 2;
    }
  }
  return -1;
}
const OPTION = /^\s*(❯)?\s*(\d+)\.\s+(.*)$/;
const RULE = /^\s*[─━]{5,}\s*$/;
function question(lines, rawLines) {
  let b = -1, tabs = null;
  for (let i = lines.length - 1; i >= 0 && b < 0; i--) { const t = tabBar(lines[i]); if (t) { b = i; tabs = t; } }
  if (b < 0) return null;
  let first = -1;
  for (let i = b + 1; i < Math.min(lines.length, b + 40); i++) if (OPTION.test(lines[i])) { first = i; break; }
  if (first < 0) return null;
  // Above the options: the question, or on the Submit tab the review and then the question.
  const head = lines.slice(b + 1, first).map(l => l.trim()).filter(Boolean);
  const review = [];
  const submit = head[0] === 'Review your answers';
  let qlines = head;
  if (submit) {
    for (const l of head.slice(1)) {
      if (/^●\s/.test(l)) review.push({ question: l.replace(/^●\s*/, ''), answer: '' });
      else if (/^→\s/.test(l) && review.length) review[review.length - 1].answer = l.replace(/^→\s*/, '');
      else if (review.length && !/\?$/.test(l)) { const r = review[review.length - 1]; if (r.answer) r.answer += ' ' + l; else r.question += ' ' + l; }
      else qlines = [l];
    }
    if (qlines === head) qlines = [];
  }
  const opts = []; let end = first, sel = null, ruleAfter = -1;
  for (let i = first; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    const m = l.match(OPTION);
    if (m) {
      const label = m[3].trim(), chosen = /\s✔$/.test(label);
      opts.push({ n: m[2], label: label.replace(/\s*✔$/, ''), description: '', ...(chosen ? { chosen } : {}) });
      if (m[1]) sel = m[2];
      end = i; continue;
    }
    if (RULE.test(l)) { ruleAfter = opts.length - 1; continue; }
    if (/Enter to select|Esc to cancel|to navigate/.test(l)) {
      // the footer, which wraps at a narrow width ("…Tab/Arrow / keys to navigate · Esc to
      // / cancel" at 30 columns): its continuation is the next few unbroken lines, and not
      // whatever is below — a composer there is what makes the picker history
      end = i;
      for (let k = i + 1; k <= i + 3 && k < lines.length && lines[k].trim() && !RULE.test(lines[k]) && !COMPOSER.test(lines[k]); k++) end = k;
      break;
    }
    if (/^\s{3,}\S/.test(l) && opts.length) { const o = opts[opts.length - 1]; o.description = (o.description ? o.description + ' ' : '') + l.trim(); end = i; continue; }
    break;
  }
  if (!opts.length || !sel) return null;
  if (!nearBottom(lines, end)) return null;
  // The free-text row is the one right above the rule that sets "Chat about this" apart;
  // once something is typed into it, its label IS that text.
  for (const [k, o] of opts.entries()) {
    if (/^Chat about this$/.test(o.label)) o.chat = true;
    else if (k === ruleAfter && opts[k + 1] && /^Chat about this$/.test(opts[k + 1].label)) o.free = true;
    else if (/^Type something\.?$/.test(o.label)) o.free = true;
  }
  for (const o of opts) if (!o.description) delete o.description;
  const typing = !!opts.find(o => o.n === sel && o.free);
  let tab = currentTab(rawLines[b]);
  if (tab < 0 || tab >= tabs.length)
    tab = submit ? tabs.findIndex(t => t.submit) : tabs.length === 1 ? 0 : tabs.findIndex(t => !t.done && !t.submit);
  return { kind: 'question', agent: 'claude', tool: '', command: '', question: qlines.join(' '), options: opts,
           tabs, tab: tab >= 0 ? tab : null, submit, review, typing, selected: sel,
           text: block(lines, b, end),
           // Not the quoted text: the tab bar truncates its labels to fit the width ("Dat…"),
           // and a resize is not a different question. Typing is: a key sent to a free-text
           // row that has become an input is text, sent to the menu it is a choice.
           fpText: `${submit ? 'submit' : ''}${typing ? 'typing' : ''}` };
}

// The prompt on this pane — a permission dialog first, since it is the one that matters
// most — or null when the pane is not waiting on a key at all.
//   The other-organization dialog first of all, and with no options: read as the unnumbered menu it
// looks like, it was offered as four buttons in the app, one of which sends the conversation to
// another organization and one of which quits the session. What is said is ours, and `org` carries
// the row its owner is to pick and the two accounts it names (lib/org-dialog.mjs orgAsk).
export function promptOn(pane) {
  const org = orgAsk(pane);
  if (org) return { kind: 'org', agent: 'claude', tool: '', command: '', question: ORG_DIALOG_ASK, options: [], text: ORG_DIALOG_ASK, org };
  const d = permissionDialog(pane);
  if (d) return { kind: 'permission', ...d };
  const lines = prep(pane);
  return question(lines, String(pane ?? '').split('\n')) || menu(lines);
}

// What makes two captures "the same prompt": its kind, tool, command and options, with
// ALL whitespace and the selection glyph dropped. Whitespace because the same dialog
// re-wraps at another width (codex breaks a path mid-word), and a resize is not a change;
// the glyph because moving the highlight is not a different question.
//   NOR IS THE TIME IT HAS LEFT. Where Claude will not wait for ever it says so in the dialog, and counts down
// (2.1.354, test/fixtures/claude-permission-countdown-*.txt): "Claude Code will automatically block this request in
// 1:32, to avoid holding up an unattended session". Read as part of the question it was another question every second:
// the Yes a phone sent was refused as an answer to one that had gone, each time, until Claude blocked the request.
// Matched with its white space gone, since it wraps, and to the last word, so nothing else of a command goes with it.
const COUNTDOWN = /(?:⚠\uFE0F?)?ClaudeCodewillautomaticallyblockthisrequestin[\d:]+,toavoidholdingupanunattendedsession/g;
export function fingerprint(p) {
  if (!p) return '';
  const norm = (x) => String(x ?? '').replace(/[❯›]/g, '').replace(/\s+/g, '').replace(COUNTDOWN, '');
  const src = [p.kind, p.agent || '', p.tool, p.command, p.question,
               (p.options || []).map(o => `${o.n}.${o.label}${o.description ? '\u0002' + o.description : ''}`).join('|'),
               p.fpText ?? p.text].map(norm).join('\u0001');
  return crypto.createHash('sha256').update(src).digest('hex').slice(0, 16);
}
// The part of a prompt a client needs, with its fingerprint — what /api/pane serves. A
// question also says where in the picker it is: its tabs, the current one, whether this is
// the Submit step and what was answered, and whether the free-text row is taking text.
export function promptSummary(pane) {
  const p = promptOn(pane);
  if (!p) return null;
  const s = { kind: p.kind, agent: p.agent || '', tool: p.tool || '', command: p.command || '', question: p.question || '',
              options: (p.options || []).map(o => ({ n: o.n, label: o.label,
                ...(o.description ? { description: o.description } : {}),
                ...(o.free ? { free: true } : {}), ...(o.chat ? { chat: true } : {}), ...(o.chosen ? { chosen: true } : {}) })),
              fingerprint: fingerprint(p) };
  // A cut-off sign-in has no server on the pane, and says so with `cut` rather than a guessed name.
  if (p.signin) Object.assign(s, { signin: true, server: p.server ?? null, ...(p.cut ? { cut: true } : {}) });
  if (p.screen) s.screen = p.screen;
  if (p.says?.length) s.says = p.says;
  // In a person's space on a Team server the card can say what is around the ghost there (session.jsx).
  if (p.screen === 'bypass' && inSpace()) s.space = true;
  if (p.parts) s.parts = p.parts;
  if (p.org) s.org = p.org;
  if (p.kind === 'question')
    Object.assign(s, { tabs: p.tabs, tab: p.tab, tabCount: p.tabs.filter(t => !t.submit).length,
                       submit: p.submit, review: p.review, typing: p.typing });
  return s;
}

// ── WHAT IS BEING ASKED, in one line ─────────────────────────────────────────
// A need-you used to reach the lead as the Notification's own words, and those say nothing:
// Claude Code sends "Claude needs your permission" for a tool call AND for an AskUserQuestion
// picker (measured on 2.1.295, notification_type "permission_prompt" both times). Read beside
// the same worker's DONE, a row that says only that looked like history, and the lead never
// learned what was wanted. The pane is the one place the ask is written down, and the
// Notification fires with the dialog already drawn (measured: identical captures at the
// hook's start and one second later), so the hook reads it from here.
//   One line, because it goes into a TSV row and a nudge: every control byte and run of
// whitespace collapses to a space, the dialog's own rules go, $HOME reads as ~, and it is
// capped — a diff in a "Create file" dialog would otherwise be the whole row.
const ASK_MAX = 200;
export function scrubLine(s, { home = '', max = ASK_MAX } = {}) {
  let t = stripAnsi(s).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/[╌─━]{3,}/g, ' ').replace(/\s+/g, ' ').trim();
  if (home && home.length > 1) t = t.split(home.replace(/\/+$/, '') + '/').join('~/');
  const cs = [...t];
  return cs.length > max ? cs.slice(0, max - 1).join('').trimEnd() + '…' : t;
}
// 2.1.295 draws the command between two dashed rules, under the tool's name, a "Tip:" and
// Claude's description of it, all of which the older shape folded into `command`. At 30
// columns the tip and the description wrap into one undivided run, so when the rules are
// there the command is taken from between them and nothing above is guessed at.
function dashedCommand(text) {
  const lines = String(text || '').split('\n');
  const r = lines.map((l, i) => (/^\s*╌{5,}\s*$/.test(l) ? i : -1)).filter(i => i >= 0);
  return r.length >= 2 ? lines.slice(r[0] + 1, r[1]).map(l => l.trim()).filter(Boolean).join(' ') : '';
}
export function askOf(p) {
  if (!p) return '';
  if (p.kind === 'permission' && p.signin && p.cut) return 'permission · an MCP server\'s sign-in, too big for the pane to show whole so its server is not read, answered only by the owner at the desk';
  if (p.kind === 'permission' && p.signin) return `permission · ${p.tool}: the sign-in to ${p.server}, answered only by the owner at the desk`;
  if (p.kind === 'permission') {
    const cmd = (p.parts?.command ? p.parts.command.replace(/\s*\n\s*/g, ' ⏎ ') : dashedCommand(p.text)) || p.command || '';
    return `permission · ${p.tool || 'tool call'}${cmd ? `: ${cmd}` : ''}`;
  }
  if (p.kind === 'org') return p.question;
  if (p.kind === 'question') {
    const opts = (p.options || []).filter(o => !o.free && !o.chat).map(o => `${o.n} ${o.label}`).join(' · ');
    return `question: ${p.question || (p.submit ? 'submit your answers?' : '')}${opts ? ` (${opts})` : ''}`;
  }
  if (p.screen === 'bypass') return `menu: Claude Code asks to run with permissions bypassed (${(p.options || []).map(o => o.label).join(' · ')})`;
  return `${p.kind || 'menu'}: ${p.question || (p.options || []).map(o => o.label).join(' · ')}`;
}
// A usage limit is not a dialog: it is a line in the transcript above an empty composer, so
// it is only looked for when the Notification already said "limit". Read from the pane
// JOINED, because at a narrow width "You've hit your session" and "limit · resets 10:20pm"
// are two lines; and the LAST one on screen, since an earlier limit may still be scrolled in
// view above it.
const LIMIT = /You[’']ve (?:hit|reached) your [\w -]{0,30}?limit(?:\s*·\s*resets\s+\S+(?:\s+\([^)]{1,40}\))?)?|(?:Claude )?usage limit reached[^.]{0,80}/gi;
export function limitOf(pane) {
  const flat = prep(pane).map(l => l.replace(/^\s*[⎿⏺●]\s*/, '').trim()).filter(Boolean).join(' ');
  const all = [...flat.matchAll(LIMIT)];
  return all.length ? `limit: ${all[all.length - 1][0].trim()}` : '';
}
// The ask for a need-you row: the prompt on the pane, else (when the caller says it was a
// limit) the limit line, else ''. `kind` says which it was, for the caller's exit code.
export function askLine(pane, { home = '', limit = false } = {}) {
  const p = promptOn(pane);
  if (p) return { kind: 'prompt', ask: scrubLine(askOf(p), { home }) };
  const l = limit ? limitOf(pane) : '';
  return l ? { kind: 'limit', ask: scrubLine(l, { home }) } : { kind: '', ask: '' };
}

// agy's selection glyph is ">", which is ALSO its composer, and at a narrow width it wraps
// an option's continuation to COLUMN 0 ("commands that start with 'touch'" under "2. Yes,
// and always allow in this conversation for" at 56 columns) — so the shared options()
// walk, which ends the list at the first unindented line, stopped at option 2 and lost the
// "4. No" that makes a decline typeable. Here every line between the question and the hint
// line belongs to the options: a numbered one starts the next, anything else continues it.
function agy(lines) {
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*Requesting permission for:\s*$/.test(lines[i])) { q = i; break; }
  if (q < 0) return null;
  let ask = -1;
  for (let i = q + 1; i < Math.min(lines.length, q + 12); i++) if (/^\s*\S.*\?\s*$/.test(lines[i]) && !/^\s*>?\s*\d+\./.test(lines[i])) { ask = i; break; }
  if (ask < 0) return null;
  const opts = []; let end = -1;
  for (let i = ask + 1; i < Math.min(lines.length, ask + 20); i++) {
    if (!lines[i].trim()) continue;
    if (/Navigate|esc to cancel/i.test(lines[i])) { end = i; break; }
    const m = lines[i].match(/^\s*>?\s*(\d+)\.\s+(.*)$/);
    if (m) opts.push({ n: m[1], label: m[2].trim() });
    else if (opts.length) opts[opts.length - 1].label += ' ' + lines[i].trim();
    else return null;
  }
  if (!opts.length || !/^Yes\b/.test(opts[0].label)) return null;
  if (end < 0) end = ask + opts.length;
  if (!nearBottom(lines, end)) return null;
  // A dialog that has been answered is history above agy's composer: a bare ">" line, or
  // "> " and a draft, between two rules. The live dialog has nothing of the kind below it.
  for (let k = end + 1; k < lines.length; k++) if (/^>(?:\s|$)/.test(lines[k]) && !/^>\s*\d+\./.test(lines[k])) return null;
  // The rule above the question closes the transcript; the line above THAT names the tool.
  let k = q - 1; while (k >= 0 && !lines[k].trim()) k--;
  let tool = '';
  if (k >= 0 && /^\s*─{10,}\s*$/.test(lines[k])) { k--; while (k >= 0 && !lines[k].trim()) k--; if (k >= 0) tool = lines[k].trim(); }
  const command = lines.slice(q + 1, ask).map(l => l.trim()).filter(Boolean).join(' ');
  return { agent: 'agy', tool: tool ? tool.toLowerCase() : 'tool call', command,
           question: lines[ask].trim(), options: opts, text: block(lines, q, end) };
}

// cursor's options are keyed by LETTERS ("Run (once) (y)", "Skip & tell the agent what to do
// instead (esc or n)") and the selected one is drawn with "→" — the same arrow as cursor's
// composer, "→ Add a follow-up". So the options are not returned as typeable numbers, the way
// opencode's are not: a phone that sent "y" and then Enter would approve on the "y" and put
// the Enter into the composer. They stay in the quoted text.
//   ESCAPE IS ONLY HALF A DECLINE HERE. Measured on a live worker: it opens "→ Tell the agent
// what to do instead (Enter to send, empty to skip, Esc to cancel)", and a second Escape goes
// back to the dialog. Enter on that empty line is the skip ("The shell command was blocked"),
// and it is answerable by itself because that line is no longer a permission dialog — so the
// hint below names both steps.
//   At 30 columns every option wraps, its continuation drawn at the same two-column indent as
// the next option's arrow, so the menu ends at the ")" that closes the decline's key hint
// rather than at a change of indentation.
function cursor(lines) {
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s?Run this command\?\s*$/.test(lines[i])) { q = i; break; }
  if (q < 0) return null;
  let sel = -1;
  for (let i = q + 1; i < Math.min(lines.length, q + 10); i++) if (/^\s*→\s+\S/.test(lines[i])) { sel = i; break; }
  if (sel < 0) return null;
  let skip = -1;
  for (let i = sel + 1; i < Math.min(lines.length, sel + 16); i++) if (/^\s*Skip\b/.test(lines[i])) { skip = i; break; }
  if (skip < 0) return null;
  let end = -1;
  for (let i = skip; i < Math.min(lines.length, skip + 4); i++) if (/\)\s*$/.test(lines[i])) { end = i; break; }
  if (end < 0) return null;
  if (!nearBottom(lines, end)) return null;
  // An answered dialog is history above cursor's composer, a "→" line of its own.
  for (let k = end + 1; k < lines.length; k++) if (/^\s*→\s/.test(lines[k])) return null;
  // The rule above the call closes the transcript; what sits between it and the question is
  // the command, "$  <cmd> in <dir>", wrapped onto as many lines as the width needs.
  let top = q;
  for (let i = q - 1; i >= Math.max(0, q - 12); i--) if (/^\s*─{10,}\s*$/.test(lines[i])) { top = i + 1; break; }
  const command = lines.slice(top, q).map(l => l.trim()).filter(Boolean).join(' ')
    .replace(/^\$\s*/, '').replace(/\s+in \S+$/, '');
  return { agent: 'cursor', tool: 'shell command', command, question: lines[q].trim(), options: [],
           text: block(lines, top, end) };
}

// The dialog on this pane, or null. Every parser runs whatever the session's agent marker
// says: the marker defaults to claude when absent, and a wrong marker must not be what
// makes a dialog invisible.
export function permissionDialog(pane) {
  const lines = prep(pane);
  return signinPermission(lines) || signinCutPermission(lines)
      || claude(lines, stripAnsi(pane).split('\n').map(l => l.replace(/\s+$/, ''))) || claudeOther(lines) || codex(lines) || opencode(lines) || agy(lines) || cursor(lines);
}

// Would sending this to that dialog approve it? {text, keys:[...]} as fleet-answer takes
// them. true = approving (or unknown, which is treated the same); false = a decline.
export function approves(dialog, { text = '', keys = [] } = {}) {
  if (!dialog) return false;
  if (keys.length) return !keys.every(k => /^(?:Escape|Esc|C-\[)$/i.test(k));
  const t = String(text).trim();
  if (/^\d+$/.test(t)) { const o = dialog.options.find(x => x.n === t); return !(o && isNo(o.label)); }
  return true;
}

// The keys that would decline it, for a refusal to hand over instead of a lecture.
export function declineHint(dialog) {
  if (dialog?.agent === 'cursor') return '--key Escape, then --key Enter at the empty "Tell the agent what to do instead" line';
  const no = (dialog?.options || []).find(o => isNo(o.label));
  return no ? `"${no.n}" (${no.label.split(/[,(]/)[0].trim()}) or --key Escape` : '--key Escape';
}

// ── an MCP server's sign-in prompt, for lib/connect-approve.mjs ──────────────
// The one dialog a connected app's re-auth step may have answered for it (docs/CONNECT.md §11),
// and so the one this file must read most narrowly. Claude Code draws it unlike the dialogs
// above (test/fixtures/claude-permission-mcp-signin*.txt, captured from 2.1.336 against the MCP
// OAuth stub): a " Tool use" heading under the full-width rule, the server's OWN name before
// "— Complete Authentication Tool: (MCP)", its one argument between two dashed rules with the
// callback under a "│" gutter, the description and a warning, then "Do you want to proceed?"
// over two options with NO numbers: "❯ No" first, the highlight on it, and "Yes" below.
// Measured on it: a digit and "y" do nothing; Down then Enter approves; Escape declines.
//   The name in the heading is the server as configured ("claude.ai Acme Docs"); the tool is
// named after it with every character outside [A-Za-z0-9_-] made "_" (mcp__claude_ai_Acme_Docs__…),
// the same rule Claude Code builds tool names with, and the tool is what is compared: a server
// whose name differs only in what that rule erases has the same tool name, so it is the same
// tool. Anything that does not read exactly like that is null, and null means "left alone".
const SIGNIN_HEAD = /^(.+?) — Complete Authentication Tool: \(MCP\)$/;
export function signinDialog(pane) { return signinFrom(prep(pane)); }
function signinFrom(lines) {
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*Do you want to proceed\?$/.test(lines[i])) { q = i; break; }
  if (q < 0) return null;
  const rest = [];
  for (let i = q + 1; i < lines.length && rest.length < 3; i++) if (lines[i].trim()) rest.push(i);
  if (rest.length < 3) return null;
  const opt = (l) => /^\s*(❯\s*)?(No|Yes)$/.exec(l);
  const a = opt(lines[rest[0]]), b = opt(lines[rest[1]]);
  if (!a || !b || a[2] !== 'No' || b[2] !== 'Yes' || !!a[1] === !!b[1]) return null;
  if (!/^\s*Esc to cancel\b/.test(lines[rest[2]]) || !nearBottom(lines, rest[2])) return null;
  let top = -1;
  for (let i = q - 1; i >= Math.max(0, q - 80); i--) if (/^\s*─{10,}$/.test(lines[i])) { top = i; break; }
  if (top < 0) return null;
  const body = [];
  for (let i = top + 1; i < q; i++) if (lines[i].trim()) body.push(lines[i].trim());
  if (body[0] !== 'Tool use') return null;
  const dash = body.reduce((o, l, i) => (/^╌{10,}$/.test(l) ? [...o, i] : o), []);
  if (dash.length < 2) return null;
  const head = SIGNIN_HEAD.exec(body.slice(1, dash[0]).join(' ').replace(/\s+/g, ' '));
  if (!head) return null;
  const args = body.slice(dash[0] + 1, dash[1]);
  if (args[0] !== 'callback_url:' || args.length < 2 || args.slice(1).some(l => /^[A-Za-z_]\w*:$/.test(l))) return null;
  const callback = args.slice(1).join('');
  const server = head[1];
  return { agent: 'claude', server, tool: `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__complete_authentication`,
           callback, choice: a[1] ? 'No' : 'Yes',
           fingerprint: crypto.createHash('sha256').update(['signin', server, callback, lines[q].trim()].join('\u0001')).digest('hex').slice(0, 16) };
}

// THE SAME PROMPT, AS EVERY OTHER READER SEES IT. The general reader above did not know it:
// claude() wants a numbered "1. Yes" first, so it fell through to menu(), which numbered "No"
// and "Yes" itself, 1 and 2. fleet-answer then read "no permission dialog" and sent whatever it
// was handed, and the phone offered two number keys that this prompt ignores (measured: a digit
// and "y" do nothing, Down then Enter approves). So it is a permission dialog whose two choices
// have NO number, and `signin` says it is the one nobody answers through here: not an agent, not
// the setting that lets agents approve, not the phone. The owner answers it at the desk, or the
// connected app's own switch does (lib/connect-approve.mjs, which reads signinDialog above and
// sends its own keys, and so is not this path).
//   What it carries is composed, never the captured block: the callback is the one argument, and
// at 56 columns it wraps over four lines whose continuations carry no scheme for a redaction to
// find, while every copy of this object is printed, served or written into an inbox row. So the
// callback is joined first (signinFrom) and then redacted (lib/secret-shape.mjs), and the
// fingerprint is signinDialog's, which tells two sign-ins apart by the callback without holding it.
export const SIGNIN_OWNER_ONLY = 'This is an MCP server\'s sign-in prompt. It is answered only by the owner, at the desk, or by the connected app\'s own switch: Settings → Connected apps → "Approve its sign-in prompt".';
function signinPermission(lines) {
  const s = signinFrom(lines);
  if (!s) return null;
  const callback = redactCallback(s.callback);
  const mark = (o) => `${s.choice === o ? '❯' : ' '} ${o}`;
  return { agent: 'claude', signin: true, server: s.server, tool: s.tool, command: callback,
           question: 'Do you want to proceed?', options: [{ n: '', label: 'No' }, { n: '', label: 'Yes' }],
           text: ['Tool use', `${s.server} — Complete Authentication Tool: (MCP)`, `callback_url: ${callback}`, '',
                  'Do you want to proceed?', mark('No'), mark('Yes')].join('\n'),
           fpText: s.fingerprint };
}

// THE SAME PROMPT, CUT TO FIT THE PANE. Claude Code draws on the alternate screen and fits the
// dialog to the pane itself: when it is taller than the pane it drops lines from the TOP and says
// so with "↑ N more lines" between the options and "Esc to cancel", and when the heading is wider
// than the pane it shortens it in the middle ("acme_stub — Complete … (MCP)"). Neither leaves the
// lost text anywhere a capture can reach: there is no scrollback on the alternate screen. Measured
// on 2.1.336 with a 140-character callback: a pane 24 rows tall hides 5 lines at 80 columns, 8 at
// 56 and 2 even at 220, which is the rule, "Tool use", the heading and "callback_url:", so a
// detached fleet session (tmux's default 80×24) never showed signinDialog a whole prompt and the
// re-auth step waited until something resized the pane.
//   This is NOT a reading of the prompt and nothing may be answered from it: it says only that the
// bottom of a No/Yes prompt shaped like this one is on the pane and how much of it is out of
// sight, so lib/connect-approve.mjs can give the pane room and read it again with signinDialog.
// { hidden: N } with N lines cut from the top; { hidden: 0, short: true } for a whole prompt whose
// heading was shortened; null for anything else.
export function signinCut(pane) {
  const c = cutFrom(prep(pane));
  return c && (c.short ? { hidden: 0, short: true } : { hidden: c.hidden });
}
// The same reading on prepared lines, with the highlighted choice beside it, for the refusal below.
function cutFrom(lines) {
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*Do you want to proceed\?$/.test(lines[i])) { q = i; break; }
  if (q < 0) return null;
  const rest = [];
  for (let i = q + 1; i < lines.length && rest.length < 4; i++) if (lines[i].trim()) rest.push(i);
  const opt = (l) => /^\s*(❯\s*)?(No|Yes)$/.exec(l ?? '');
  const a = opt(lines[rest[0]]), b = opt(lines[rest[1]]);
  if (!a || !b || a[2] !== 'No' || b[2] !== 'Yes' || !!a[1] === !!b[1]) return null;
  const more = /^\s*↑ (\d{1,4}) more lines?$/.exec(lines[rest[2]] ?? '');
  const esc = rest[more ? 3 : 2];
  if (esc === undefined || !/^\s*Esc to cancel\b/.test(lines[esc]) || !nearBottom(lines, esc)) return null;
  const choice = a[1] ? 'No' : 'Yes';
  if (more) return Number(more[1]) > 0 ? { hidden: Number(more[1]), choice } : null;
  // Whole, so the only thing that can be missing is the width: the heading under "Tool use".
  let top = -1;
  for (let i = q - 1; i >= Math.max(0, q - 80); i--) if (/^\s*─{10,}$/.test(lines[i])) { top = i; break; }
  if (top < 0) return null;
  const body = [];
  for (let i = top + 1; i < q; i++) if (lines[i].trim()) body.push(lines[i].trim());
  if (body[0] !== 'Tool use' || !/^.+ — .*….*\(MCP\)$/.test(body[1] ?? '')) return null;
  return { hidden: 0, short: true, choice };
}

// AND THE SAME PROMPT, CUT, AS EVERY OTHER READER SEES IT. signinPermission above is built on
// signinFrom, which needs the whole prompt, and claude() wants a numbered "1. Yes": on a cut prompt
// every reader in permissionDialog returned null, so fleet-answer read "no dialog here" and sent
// whatever it was handed. Down then Enter, the keys that approve it, went through on every detached
// session, since tmux draws one at 80×24 until a client attaches and that is a size this prompt
// does not fit. The phone read the shortened heading's form as a plain menu, "1=No, 2=Yes", and
// the cut forms as nothing at all.
//   A REFUSAL MAY MATCH MORE LOOSELY THAN AN APPROVAL. Refusing a key on a looser reading costs a
// key the owner sends at the desk instead; approving on one is the hole. So this reading is used
// only to refuse: it is a permission dialog marked `signin`, which fleet-answer, the MCP dispatch
// and the phone already answer with "the owner's, at the desk". lib/connect-approve.mjs, the one
// path that approves this prompt, does not read permissionDialog, and nothing is approved from it.
//   It carries no server, tool or callback, because they are out of sight: what is left of the
// heading is no guide either, since a long server name is shortened in the middle too. A name
// guessed from it would be shown as if it had been read. The text is composed for the same reason
// signinPermission's is, and never quotes the pane, whose visible lines may still hold part of the
// callback. Its fingerprint is the same for every cut sign-in, which is the truth: with the server
// and the callback gone, there is nothing left on the pane that tells one from another, and the
// highlight and the pane's size are not a different prompt.
function signinCutPermission(lines) {
  const c = cutFrom(lines);
  if (!c) return null;
  const mark = (o) => `${c.choice === o ? '❯' : ' '} ${o}`;
  const how = c.short ? 'its heading shortened to fit the pane'
                      : `cut off by the pane, ${c.hidden} line${c.hidden === 1 ? '' : 's'} out of sight above it`;
  return { agent: 'claude', signin: true, cut: true, hidden: c.hidden, server: null, tool: null, command: '',
           question: 'Do you want to proceed?', options: [{ n: '', label: 'No' }, { n: '', label: 'Yes' }],
           text: [`An MCP server's sign-in prompt, ${how}: which server, and the callback it was given, are not read.`, '',
                  'Do you want to proceed?', mark('No'), mark('Yes')].join('\n'),
           fpText: 'signin-cut' };
}

// ── CLI, for bin/fleet-answer ─────────────────────────────────────────────
//   node lib/permission-dialog.mjs [--text T] [--key K]... [--expect FP] < pane
//   node lib/permission-dialog.mjs --fingerprint < pane      (the prompt as JSON, or null)
//   node lib/permission-dialog.mjs --ask [--limit] < pane    (what it asks, one line: exit 0
//        a prompt is on the pane, 2 only a usage-limit line (with --limit), 1 nothing)
// Exit 0: no permission dialog on the pane — and "question-option" on stdout when the text
// is an option number of a question picker, which must go without Enter. 10: a dialog, and these keys decline it.
// 11: a dialog, and these keys would approve it (or cannot be shown not to). The dialog
// is printed on stdout in both dialog cases, and the decline hint as its last line.
// 12: --expect was given and the pane is not showing that prompt any more — or no prompt
// at all. Checked FIRST: a key meant for a prompt that has gone is refused before anything
// else is asked about it.
// 13: an MCP server's sign-in prompt (signinPermission), or the bottom of one the pane cuts off
// (signinCutPermission). Whatever the keys: there is no key fleet-answer may send to it, a decline
// included. The prompt and SIGNIN_OWNER_ONLY on stdout.
if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2); let text = ''; const keys = []; let expect = null; let fp = false;
  let ask = false, limit = false, selected = false, walk = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ask') ask = true;
    else if (argv[i] === '--selected') selected = true;
    else if (argv[i] === '--walk') walk = true;
    else if (argv[i] === '--limit') limit = true;
    else if (argv[i] === '--text') text = argv[++i] ?? '';
    else if (argv[i] === '--key') keys.push(argv[++i] ?? '');
    else if (argv[i] === '--expect') expect = argv[++i] ?? '';
    else if (argv[i] === '--fingerprint') fp = true;
  }
  const chunks = [];
  process.stdin.on('data', c => chunks.push(c));
  process.stdin.on('end', () => {
    const pane = Buffer.concat(chunks).toString('utf8');
    if (fp) { process.stdout.write(JSON.stringify(promptSummary(pane)) + '\n'); process.exit(0); }
    if (ask) {
      const a = askLine(pane, { home: process.env.HOME || '', limit });
      if (a.ask) process.stdout.write(a.ask + '\n');
      process.exit(a.kind === 'prompt' ? 0 : a.kind === 'limit' ? 2 : 1);
    }
    if (expect !== null) {
      const now = promptSummary(pane);
      if (!now || !expect || now.fingerprint !== expect) {
        process.stdout.write(now ? `the pane now shows a different prompt (${now.kind}${now.tool ? ' · ' + now.tool : ''}: ${now.question || now.command})\n`
                                 : 'the pane is not showing a prompt any more\n');
        process.exit(12);
      }
    }
    // Which option of an unnumbered menu the "❯" is on: what fleet-answer reads back after its
    // arrows, before it presses Enter. Nothing when the pane shows no such menu.
    if (selected) {
      const m = promptOn(pane);
      if (m && m.unnumbered) process.stdout.write(`${m.selected}\n`);
      process.exit(0);
    }
    // The number of an UNNUMBERED menu's option is not a key that menu takes: Claude's consent
    // and trust menus ignore a digit, so the app's "Yes, I accept" sent "2", nothing moved, and
    // an agent's "2" + Enter chose whatever was highlighted, "No, exit". The arrows that walk
    // from the selection to that option, for fleet-answer to press and check before its Enter.
    const arrows = (p) => {
      const o = p && p.unnumbered && p.selected !== '0' ? p.options.find(o => o.n === String(text).trim()) : null;
      if (!o) return;
      const by = Number(o.n) - Number(p.selected);
      process.stdout.write(`menu-arrows ${by < 0 ? 'Up' : 'Down'} ${Math.abs(by)} ${o.n} ${o.label}\n`);
    };
    // For a permission dialog they are asked for on their own: below, what is printed is the dialog.
    if (walk) { arrows(promptOn(pane)); process.exit(0); }
    const d = permissionDialog(pane);
    if (!d) {
      // A digit for one of a question picker's options selects AND advances, so the Enter
      // fleet-answer would press after it lands on the NEXT tab and picks whatever is
      // highlighted there. Said on stdout for fleet-answer to drop the Enter.
      const q = keys.length ? null : promptOn(pane);
      if (q && q.kind === 'question' && !q.typing && q.options.some(o => o.n === String(text).trim()))
        process.stdout.write('question-option\n');
      arrows(q);
      process.exit(0);
    }
    if (d.signin) { process.stdout.write(`${d.agent} · ${d.tool || 'an MCP server\'s sign-in, too big for the pane to show whole'}\n${d.text}\n${SIGNIN_OWNER_ONLY}\n`); process.exit(13); }
    process.stdout.write(`${d.agent} · ${d.tool || 'tool call'}\n${d.text}\nto decline: ${declineHint(d)}\n`);
    process.exit(approves(d, { text, keys }) ? 11 : 10);
  });
}
