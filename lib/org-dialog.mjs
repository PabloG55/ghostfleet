// lib/org-dialog.mjs — is this pane stopped on Claude Code's "This session belongs to another
// organization"?
//
// When a profile's login changes to an account in another organization (docs/OPERATIONS.md,
// "Organizations"), every running session stops at its next message on a menu:
//
//     This session belongs to another organization
//     Started as    dev@example.com (Acme)
//     Logged in as  dev@example.com (Acme Backup)
//     ❯ Exit Claude Code
//       Change login
//       Copy to dev@example.com (Acme Backup) and continue
//       Continue, and don't ask again for dev@example.com (Acme) → dev@example.com (Acme Backup)
//     enter to confirm · esc to exit
//
// and its last row leads to a second screen, highlighted on "Go Back":
//
//     Continue this session as dev@example.com (Acme Backup)?
//     Continuing this conversation in a new account shares its history, including the files that
//     Claude read, with that account. [...] You won't be asked again about sessions started as
//     dev@example.com (Acme) while you're logged in as dev@example.com (Acme Backup).
//       Continue
//     ❯ Go Back
//     enter to confirm · esc to cancel
//
// THE FIRST ONE'S HIGHLIGHT STARTS ON EXIT, and Escape exits too. So the two keys everything here ends a send
// with, or backs out of a dialog with, both quit the session. To the rest of the fleet the pane
// looked idle (no spinner, no numbered options), and idle is what everything feels free to type
// into: about ten sessions stopped at once, twice, and each one read "ready".
//
// ONE READER, asked by everything that reports a status and by everything that presses a key.
// It answers only "is it there", and leans towards YES: a dialog whose wording moved a little is
// still not a pane to type into. Choosing one of its rows needs the opposite lean (any difference
// means no key), so nothing may choose a row on this function's word.
//
// What it must not do is call a session stopped because its conversation QUOTES the dialog, or
// because somebody pasted it into the composer. Both of those have the composer under them, and
// the dialog replaces the composer, so what is read is only what comes after the last rule.
//
// THE TWO ACCOUNTS ARE THE DIALOG'S OWN WORDS (orgAsk), never the profile's login as it is now. A
// dialog stays as it was drawn: seven sessions still named the previous login after the profile had
// switched back, and the row their owner had to look for was the one on the pane.
//
// AND CLAUDE'S QUESTION ABOUT ITS DEFAULT MODE (onModeAsk, below), which is asked for here too because
// every command that types into a pane already asks this file first.
import { isMain } from './is-main.mjs';
import { plainBorders, TITLED } from './titled-border.mjs';

// What a person is told, wherever a send is refused or a card is drawn. lib/org-dialog.sh carries
// the same sentence for the shell commands; the suite holds the two together.
export const ORG_DIALOG_WHY = 'it is stopped on Claude Code\'s "This session belongs to another organization" dialog. Enter or Escape there can quit the session, so nothing is typed into it. The owner opens the session in its own terminal and chooses there.';

// The same, as the one line that says what a session is waiting for.
export const ORG_DIALOG_ASK = 'This session belongs to another organization. The owner opens it in its own terminal and chooses there: nothing is typed into it from here, because Enter or Escape can quit the session.';

const strip = (s) => String(s ?? '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '');

// A row of ▔ is this dialog's own top edge; ─ and its relatives are the composer's rules, a box's
// edges and the transcript's separators.
// A session with a title has it drawn into the composer's top rule, and draws the same line UNDER a
// dialog, where no composer follows (lib/titled-border.awk). Taken for an edge there, with eight glyphs
// or more ahead of the title, it left nothing below it to read: the dialog was not seen at all.
const EDGE = /^\s*[╭╰├┌└]?[▔─━═]{8,}/;
const edge = (l) => EDGE.test(l) && !(TITLED.test(l) && /[^─\s]/.test(l));
// A composer, or another agent's, with or without a draft in it. The dialog's own rows are
// looked at before this is asked, so its highlighted row is never taken for one.
const COMPOSER = /^\s*[❯›>](?:\s|$)/;
const NUMBERED = /^\s*[❯›]?\s*\d+\.\s+\S/;
// How much may follow the dialog: a status line or two, never a conversation.
const UNDER = 4;
// With the top cut off by a short pane there is no edge to start from.
const REACH = 24;

// Whitespace is dropped before matching, so a row wrapped at 30 columns, or broken in the middle
// of a word by a pane that was just made narrower, reads the same as one line.
const squeeze = (lines) => lines.join('').replace(/\s+/g, '').replace(/[’‘]/g, "'").toLowerCase();
const SIGNS = {
  title:  /thissessionbelongstoanother/,
  exit:   /exitclaudecode/,
  login:  /changelogin/,
  copy:   /copyto.+andcontinue/,
  keep:   /continue,anddon'taskagainfor/,
  footer: /esctoexit/,
  // the second screen
  going:  /continuethissessionas/,
  shares: /shares?itshistory/,
  wont:   /won'tbeaskedagainabout/,
  back:   /goback/,
  cancel: /esctocancel/,
};
const signs = (lines) => { const s = squeeze(lines); return Object.keys(SIGNS).filter(k => SIGNS[k].test(s)); };

// Every row of the dialog is indented, so one that starts at the edge is the rest of a row tmux cut to
// fit, in the middle of a word as often as not. The join says so, and no name is read across it.
const CUT = '\0';
// What is under the last rule or box edge on the pane: a dialog's own lines, when one is up.
function bottom(pane) {
  const all = plainBorders(strip(pane).split('\n').map(l => l.replace(/\s+$/, '')));
  let top = -1;
  for (let i = all.length - 1; i >= 0; i--) if (edge(all[i])) { top = i; break; }
  let rows = all.slice(top + 1).filter(l => l.trim());
  if (top < 0) rows = rows.slice(-REACH);
  return rows;
}
// The dialog's own lines, and which of its signs they carry; null for a pane that is not on it.
function read(pane) {
  const rows = bottom(pane);
  if (!rows.length) return null;
  const seen = signs(rows), has = (k) => seen.includes(k);
  if (seen.length < 2) return null;
  // One of the parts only this dialog has. "esc to exit" and "Exit Claude Code" are not enough by
  // themselves, nor "Go Back" and "esc to cancel": other menus of Claude Code's end in them.
  if (!(has('title') || has('keep') || has('going') || has('wont') || (has('exit') && has('login')))) return null;
  // Its rows carry no numbers. A numbered menu saying these words is a question an agent asked
  // about the dialog, and is answered like any other question.
  if (!has('footer') && rows.some(l => NUMBERED.test(l))) return null;
  let end = rows.length;
  while (end > 1 && signs(rows.slice(0, end - 1)).length === seen.length) end--;
  const under = rows.slice(end);
  if (under.length > UNDER || under.some(l => COMPOSER.test(l))) return null;
  return { has, text: rows.slice(0, end).map(l => (/^\s/.test(l) ? ' ' : CUT) + l.trim().replace(/^❯\s+/, '')).join('').replace(/\s+/g, ' ').replace(/[’‘]/g, "'") };
}
export const onOrgDialog = (pane) => read(pane) !== null;

// WHAT THE OWNER HAS TO DO ON IT, for the card that tells them: { row, from, to }, or null.
//   row   'keep' the "don't ask again" row is there; 'copy' it is not and "Copy to … and continue"
//         is; 'confirm' the second screen, where the answer is "Continue"; '' none could be read.
//   from, to   both accounts as the dialog writes them, or both '' when either is not whole (a pane
//         cut in the middle of a word): half a name is not one to go looking for.
const ACC = "([^\\s()\\0]+@[^\\s()\\0]+ \\([^()→❯…\\0]{1,120}\\))";
const PAIRS = [`don't ask again for ${ACC} → ${ACC}`, `started as ${ACC} while you're logged in as ${ACC}`, `Started as ${ACC} Logged in as ${ACC}`]
  .map(p => new RegExp(p));
export function orgAsk(pane) {
  const d = read(pane);
  if (!d) return null;
  const row = d.has('going') || d.has('wont') ? 'confirm' : d.has('keep') ? 'keep' : d.has('copy') ? 'copy' : '';
  const [, from = '', to = ''] = PAIRS.map(p => p.exec(d.text)).find(Boolean) || [];
  return { row, from, to };
}

// ── "MAKE AUTO MODE YOUR DEFAULT PERMISSION MODE?" ──────────────────────────
// Claude Code 2.1.354 asks this when a session starts, before its input box is drawn, if the person's own
// settings name a default mode that is not auto (test/fixtures/claude-auto-default-*col.txt, captured):
//
//       Make auto mode your default permission mode?
//       Auto mode lets Claude handle permission prompts automatically. [...]
//       ❯ Yes, set auto mode as my default permission mode
//         No, keep manual mode
//       enter to confirm · esc to decline
//
// ITS HIGHLIGHT STARTS ON YES, AND YES IS WRITTEN DOWN. Measured on that version: Enter puts
// `defaultMode: auto` into the person's settings, for every session they start from then on, and takes
// the running one out of the mode it was started in. Escape is a No that is not asked again. A paste and
// the Enter after it do nothing at all, so a brief sent there was gone while the send said it went.
// The `❯` is also what says a claude is ready for its first prompt.
//   So it is the owner's to answer, as the dialog above is, and no command of ours types into it. They
// may answer it from the app, which this one allows: no answer to it can end the session.
export const MODE_ASK_WHY = 'it is on Claude Code\'s question "Make auto mode your default permission mode?". The answer is written into the owner\'s own settings, so nothing is typed into it from here and no agent answers it. The owner answers it in the session\'s chat in the app, or in its own terminal.';
const MODE_SIGNS = [/makeautomodeyourdefaultpermissionmode/, /yes,setautomodeasmydefaultpermissionmode/, /no,keepmanualmode/];
export function onModeAsk(pane) {
  const rows = bottom(pane), seen = (l) => { const s = squeeze(l).replace(/[❯›]/g, ''); return MODE_SIGNS.filter(re => re.test(s)).length; };
  const all = seen(rows);
  if (all < 2 || rows.some(l => NUMBERED.test(l))) return false;
  let end = rows.length;
  while (end > 1 && seen(rows.slice(0, end - 1)) === all) end--;
  const under = rows.slice(end);
  return under.length <= UNDER && !under.some(l => COMPOSER.test(l));
}

// ── CLAUDE'S CONSENT TO RUN WITHOUT ASKING FIRST ─────────────────────────────
// The first time a Claude is started in bypass mode on a machine, before its input box is drawn
// (test/fixtures/claude-bypass-consent-*.txt, captured from 2.1.332 to 2.1.352):
//
//       WARNING: Claude Code running in Bypass Permissions mode
//       [...]
//       ❯ No, exit
//         Yes, I accept
//       enter to confirm · esc to cancel
//
// ITS HIGHLIGHT STARTS ON NO, AND NO ENDS THE SESSION. A message pasted there is ignored and the Enter
// after it is an answer: measured, a line sent to a new ghost while its owner was still reading closed
// it, and the send said it went. So nothing is typed into it either, and the owner's own tap goes in.
//   Read by its two answers to the letter, one under the other and without numbers: a short pane has
// lost the warning above them, and the Enter there does the same.
export const CONSENT_ASK_WHY = 'it is on Claude Code\'s consent to run without asking first ("No, exit" / "Yes, I accept"). Enter there ends the session, so nothing is typed into it from here and no agent answers it. The owner answers it, in its chat in the app or in its own terminal.';
export function onConsentAsk(pane) {
  const rows = bottom(pane), words = rows.map(l => squeeze([l]).replace(/^[❯›]/, ''));
  const no = words.lastIndexOf('no,exit');
  if (no < 0 || words[no + 1] !== 'yes,iaccept') return false;
  const under = rows.slice(no + 2);
  return under.length <= UNDER && !under.some(l => COMPOSER.test(l));
}
// WHAT A CLAUDE ASKS ITS OWNER BEFORE IT STARTS, as one word, or null. Both draw no input box, so whoever
// waits for a prompt waits for the owner.
export const opensOnAsk = (pane) => (onModeAsk(pane) ? 'mode' : onConsentAsk(pane) ? 'consent' : null);

// ── CLI, for the shell commands (lib/org-dialog.sh) ─────────────────────────
//   node lib/org-dialog.mjs < pane            exit 0: it is on the other-organization dialog. 11: on
//                                             the question about the default mode. 12: on the consent to
//                                             run without asking first. 10: on none of them.
//   node lib/org-dialog.mjs --each MARK < panes    many panes, each under a line "MARK<name>": prints
//                                             the name of every one that is on either, with a tab and
//                                             "mode" or "consent" after it for the others, exit 0
// ANY OTHER EXIT IS "COULD NOT TELL", and the callers take that as yes. A node that fails to start
// or throws exits 1, which is why "it is not" has a number of its own.
if (isMain(import.meta.url)) {
  const chunks = [];
  process.stdin.on('data', c => chunks.push(c));
  process.stdin.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    if (process.argv[2] === '--each') {
      const mark = process.argv[3];
      if (mark) for (const part of `\n${text}`.split(`\n${mark}`).slice(1)) {
        const nl = part.indexOf('\n');
        const pane = nl > 0 ? part.slice(nl + 1) : '';
        if (pane && onOrgDialog(pane)) process.stdout.write(`${part.slice(0, nl)}\n`);
        else if (pane && opensOnAsk(pane)) process.stdout.write(`${part.slice(0, nl)}\t${opensOnAsk(pane)}\n`);
      }
      process.exitCode = 0;
    } else process.exitCode = onOrgDialog(text) ? 0 : { mode: 11, consent: 12 }[opensOnAsk(text)] ?? 10;
  });
}
