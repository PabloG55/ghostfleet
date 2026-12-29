import { plainBorders } from './titled-border.mjs';

// THE PASTE PROMPT, in every shape Claude has drawn it. Through 2.1.336 it was one line, "Paste code
// here if prompted >". 2.1.350 and 2.1.352 draw the words on one line and its input's ">" alone on
// the next (test/fixtures/claude-account-login-short-link-*, claude-account-login-2.1.352-*). And
// 2.1.332, the Claude the Windows installer pins, draws the input as a BOX under the words, three
// lines of its own with no ">" in them (claude-account-login-boxed-*, 56 to 200 columns): read for a
// ">" only, a fresh install's sign-in reached Claude's page and was then "no account sign-in URL
// appeared", every time, at any speed. The versions do not order the shapes (2.1.332 boxed, 2.1.336
// one line), so all three are read whatever the version says. Nothing may be in the input in any
// shape: a prompt that already holds a paste is not one to type a code into.
const PASTE_PROMPT = /^[ \t]*Paste code here(?: if prompted)?(?:[ \t]+>|[ \t]*\n[ \t]*>|[ \t]*\n[ \t]*╭─+╮[ \t]*\n[ \t]*│[ \t]*│[ \t]*\n[ \t]*╰─+╯)[ \t]*$/m;

// CLAUDE DID NOT TAKE THE CODE, which it says on the screen and nowhere else. Measured on 2.1.354 at 40
// to 200 columns, both within 300 ms of the code:
//   'partial'  a code with no "#" in it, so copied in part: a ✘ under the prompt, which is still there
//              for the whole one, with the same link (claude-account-login-partial-*);
//   'refused'  any other: "OAuth error: …", with "Press Enter to retry" in the prompt's place and no
//              prompt or link left (claude-code-refused-*).
// Read as nothing, the refused screen kept a person waiting for a sign-in Claude had already turned
// down, and their Try again asked a screen that could not answer it.
//   Quoted is not said: under "Press Enter to retry" there is Claude's own last line and its frame, and
// a session that only talks about this screen has its composer there.
export function codeRefusal(pane) {
  const lines = String(pane).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const retry = lines.findLastIndex(l => /^\s*Press Enter to retry\s*$/.test(l));
  if (retry >= 0 && lines.slice(retry + 1).every(l => /^\s*$|^\s*esc to \w[\w ]*$|^─/.test(l))) {
    let at = retry - 1;
    while (at >= 0 && !lines[at].trim()) at--;
    while (at > 0 && lines[at - 1].trim()) at--;
    if (/^\s*(?:✘\s+)?OAuth error:/.test(lines[at] || '')) return 'refused';
  }
  const m = PASTE_PROMPT.exec(lines.join('\n'));
  return m && /^\s*✘ /.test(lines.join('\n').slice(m.index + m[0].length).split('\n').find(l => l.trim()) || '') ? 'partial' : null;
}

// Account errors are engine UI, not mentions of /login in an assistant's prose.
// Join soft wraps within a UI block so narrow terminals keep the same answer.
export function accountLoginReason(pane) {
  const text = String(pane).replace(/\x1b\[[0-9;]*m/g, '');
  if (PASTE_PROMPT.test(text) || codeRefusal(text)) return 'Claude account sign-in';
  if (/^\s*Select login method:\s*$/m.test(text) && /Claude account with subscription/.test(text)) return 'Claude account sign-in';
  for (const block of [...text.split('\n'), ...text.split(/\n\s*\n/)]) {
    const line = block.replace(/(\S)\n(?=\S)/g, '$1').replace(/\n\s*/g, ' ').trim();
    if (/^(?:(?:⎿|API Error:)\s*)?(?:API Error:\s*401\s*[·:]\s*)?(?:Not logged in|OAuth token (?:revoked|has expired)|Login expired|Login reached its time limit|Invalid API key)\s*·\s*Please run \/login(?:\s|$)/i.test(line)
      || /^(?:⎿\s*)?(?:API Error:\s*401\s*[·:]\s*)?(?:OAuth token has expired|OAuth refresh token is no longer valid).*Please run \/login/i.test(line)
      || /^Authentication required\s*·\s*Sign in again to continue\s*$/.test(line)
      // A login with a fixed lifetime that has run out (2.1.336's own three sentences): no refresh
      // brings it back, so it is a sign-in and never a limit to wait out.
      || /^(?:⎿\s*)?(?:API Error:\s*401\s*[·:]\s*)?Failed to authenticate: this login reached its time limit\b/i.test(line)) return 'Claude account sign-in';
  }
  return null;
}

// THE TWO SCREENS OF A CLAUDE WITH NO ACCOUNT THAT ARE NOT A SIGN-IN SCREEN. Neither is one the
// account sign-in above can be started from by typing /login, so accountLoginReason does not say
// them; what reads them is what has to know that a Claude cannot work (lib/ghosts.mjs, whose
// keeper restarted these as crashes).
//   SIGNED OUT, AT A READY PROMPT. Claude starts or resumes, draws its composer, and says it has no
// account in the footer under it and nowhere else: "Not logged in · Run /login" on 2.1.321
// (test/fixtures/claude-logged-out-resume-*), "Not logged in · run /login" on 2.1.336
// (claude-logged-out-start-*), so the case is no part of the shape. The lines under the composer's last
// rule are read, and one line over it, the hint's slot (hintAt): with DISABLE_TELEMETRY set, 2.1.354
// says it there and nowhere under the box (claude-logged-out-2.1.354-no-telemetry-*). Everything else
// above the box is the conversation, whose words are anybody's. A pane with no rule has no composer and
// no footer. bin/fleet-hibernate's logged_out_footer reads the same lines with the same pattern.
//   THE SLOT CHANGES. It holds one hint at a time: the effort for the first 8 seconds, these words from
// about second 12, and now and then one about tmux, with the signed-out words nowhere on the screen. So
// a yes is a yes, and one look that finds nothing is not proof that Claude is signed in.
export const LOGGED_OUT_FOOTER = /(?:^|\s)Not logged in · (?:Please )?run \/login\s*$/i;
const LOGGED_OUT_HINT = /^\s*Not logged in · (?:Please )?run \/login\s*$/i;   // alone on its line
export function loggedOutFooter(pane) {
  const lines = plainLines(pane), last = lastRule(lines);
  if (last < 0 || lastBoxTop(lines) > last) return false;
  const box = bottomBox(lines), hint = box ? hintAt(lines, box) : -1;
  return lines.slice(last + 1).some(l => LOGGED_OUT_FOOTER.test(l)) || (hint >= 0 && LOGGED_OUT_HINT.test(lines[hint]));
}
//   NEVER SET UP: a machine where Claude has not run opens on its theme picker, before any sign-in,
// and draws no prompt at all (claude-first-run-theme-*, 2.1.336, 40 to 200 columns). Read by its
// two onboarding lines, each on lines of its own: "Let's get started.", which /theme in a running
// session does not draw, and the picker's question under it, which wraps under 80 columns. And by
// what it does NOT draw: no composer anywhere below them. A resumed conversation redraws what was
// said in it, so a ghost that once quoted this screen has both lines on its pane, with its prompt
// under them.
export function firstRunScreen(pane) {
  const lines = plainLines(pane);
  const at = lines.findLastIndex(l => /^\s*Let.{1,3}s get started\.\s*$/.test(l));
  if (at < 0 || lines.slice(at).some(l => /^[─▔]/.test(l))) return false;
  return lines.slice(at + 1).join('\n').split(/\n\s*\n/).some(block => /^Choose the text style that looks best with your terminal$/
    .test(block.split('\n').map(l => l.trim()).filter(l => l && !/^To change this later/.test(l)).join(' ')));
}
export const FIRST_RUN = 'Claude first-run setup';
//   RAN OUT, IN A TURN. The answer to a message is "∷ Login expired · Please run /login" and nothing else on
// the screen says so (claude-login-expired-*, 2.1.354, 40 to 200 columns): the footer is as it was, and
// `claude auth status` said signed in until that very turn. Read by the words alone it would be read for
// good, since the line stays in the conversation: under the next answer, and in a reopened one, which draws
// it again however signed in Claude is by then. A ghost started again because of that line would show it
// again and be started again. So it counts only as THE LAST THING SAID, right above the composer, and only
// where this Claude itself still says that it is so: its composer offers "Once fixed, send a message", which
// it does after an error of its own and never in a reopened conversation, or its footer says signed out.
export const RAN_OUT = 'Claude account sign-in ran out';
const plainLines = (pane) => String(pane).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
const lastRule = (lines) => lines.findLastIndex(l => /^─/.test(l));
// THE TOP EDGE OF A DIALOG IS A LINE OF ─ OR ONE OF ▔: the Login box has the second with DISABLE_TELEMETRY
// set (claude-login-method-2.1.354-no-telemetry-*). ▔ is never an edge of the composer, so under one there
// is none, whatever pair of rules the conversation above it holds.
const lastBoxTop = (lines) => lines.findLastIndex(l => /^▔/.test(l));
// The input box at the bottom of a pane, whatever is typed in it: the lines its two rules are on. A title
// cut to the pane's width leaves no rule glyph at the start of the top one (lib/titled-border.mjs).
function bottomBox(lines) {
  const plain = plainBorders(lines), under = lastRule(plain);
  if (lastBoxTop(lines) > under) return null;
  const at = lastRule(plain.slice(0, Math.max(0, under)));
  return at >= 0 && /^[❯!]/.test(plain.slice(at + 1, under).find(l => l.trim()) || '') ? { at, under } : null;
}
// The composer: that box with one line in it, and what the line holds. Null when a dialog or a sign-in is
// there instead, which has one rule over it and no second one, and under a title cut to the pane's width.
function composer(lines) {
  const box = bottomBox(lines);
  if (!box || !/^─/.test(lines[box.at])) return null;
  const held = lines.slice(box.at + 1, box.under).filter(l => l.trim());
  return held.length === 1 && /^❯/.test(held[0]) ? { ...box, held: held[0].slice(1).trim() } : null;
}
// THE HINT'S SLOT, the one line that touches the box's top rule: the index of a hint in it, or -1. Touching is
// not enough, since a narrow pane puts the end of a wrapped line there (claude-limit-hit-30col): a hint is
// drawn to the right, so in every capture it ends one or two columns before the rule does, with a wide gap to
// its left. At least 8 empty columns are asked for, and not the 17 those captures have: they are of wide panes,
// and in one of 40 columns the signed-out words begin after 12. A wrapped line begins after 2. Measured against
// the bottom rule, which is as long as the top one and never holds a title, whose glyphs may be two columns wide.
function hintAt(lines, { at, under }) {
  const line = (lines[at - 1] || '').trimEnd(), short = [...lines[under].trimEnd()].length - [...line].length;
  return line && line.search(/\S/) >= 8 && short >= 1 && short <= 2 ? at - 1 : -1;
}
// The last thing said above the composer, its soft wraps joined: from the last line that says anything up to
// the one that starts with a sign of Claude's own. A hint in its slot is nothing said.
function lastSaid(lines, box) {
  const hint = hintAt(lines, box);
  let end = (hint >= 0 ? hint : box.at) - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  let from = end;
  while (from > 0 && end - from < 3 && /^\s+[^\s⎿]/.test(lines[from])) from--;
  return lines.slice(Math.max(0, from), end + 1).map(l => l.trim()).join(' ');
}
export function signinRanOut(pane) {
  const lines = plainLines(pane), box = composer(lines);
  return !!box && /^[∷⎿] ?Login expired · Please run \/login$/.test(lastSaid(lines, box).replace(/\s+/g, ' '))
    && (box.held === 'Once fixed, send a message' || loggedOutFooter(pane));
}
// READY, AND ASKING NOTHING: a composer at the bottom, so a command typed there is a command. What a sign-in
// that is made AGAIN is typed into, since a Claude that is signed in shows no sign-in screen of its own.
export const atPrompt = (pane) => !!composer(plainLines(pane));
// SIGNED IN, in the words of the sign-in that took the code (claude-login-again-*, 2.1.354): "✔ Login
// successful. Press Enter to continue", in the Login box, or "⎿ Login successful" once somebody pressed it.
// The one thing that says how a sign-in made OVER another ended: `claude auth status` says signed in before
// it, after it, and after a code that was refused. The line above it names the account, and is not read.
export function loginTaken(pane) {
  const lines = plainLines(pane), box = composer(lines);
  if (box) return /^⎿ ?Login successful$/.test(lastSaid(lines, box).replace(/\s+/g, ' '));
  const own = lines.slice(Math.max(lastRule(lines), lastBoxTop(lines)) + 1).map(l => l.trim()).filter(Boolean);
  return own[0] === 'Login' && / ?✔ Login successful\. Press Enter to continue$/.test(own.join(' '));
}
// What keeps a Claude from working for want of an account: a sign-in screen, one that ran out, a signed-out
// footer, or a first run.
export function claudeSigninReason(pane) {
  return accountLoginReason(pane) || (signinRanOut(pane) ? RAN_OUT : null) || (loggedOutFooter(pane) ? 'Claude account sign-in' : null) || (firstRunScreen(pane) ? FIRST_RUN : null);
}

export function accountLoginPrompt(pane) {
  return PASTE_PROMPT.test(String(pane));
}

// THE LINK, READ WHOLE. Claude draws a link wider than its pane over several lines itself, so the
// breaks are hard ones that tmux -J cannot rejoin: the full link wraps at every width up to 200 and
// the short one below 78 columns (the fixtures named above). Read to its first line only, the full
// link has no state and the short one half a handle, either is no link, and the sign-in reads as
// "no URL appeared" while Claude sits at its prompt with one on the screen. So a line that is the
// link's start and nothing after it takes the lines under it for as long as each is link
// characters from its first column; a blank line, or one with a space in it, ends the link.
//   Two shapes are accepted, and never another origin or path. The full link (through 2.1.336)
// carries its PKCE parameters, state and code_challenge. The short one (2.1.350) is claude.ai's
// /oauth/authorize with one opaque handle for its whole query, so there is no state here to read:
// the Claude that drew it holds it, and is the one that checks a code against it
// (finishAccountLogin).
const LINK_LINE = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+[ \t]*$/;
export function accountLoginURL(pane) {
  if (!accountLoginPrompt(pane)) return null;
  const lines = String(pane).split('\n');
  const at = lines.findIndex(l => /^https:\/\/\S/.test(l));
  if (at < 0) return null;
  let raw = lines[at].match(/^https:\/\/\S+/)[0];
  if (LINK_LINE.test(lines[at])) for (let i = at + 1; i < lines.length && LINK_LINE.test(lines[i]); i++) raw += lines[i].trimEnd();
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash
      || !['claude.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com'].includes(u.hostname)
      || !['/cai/oauth/authorize', '/oauth/authorize'].includes(u.pathname)) return null;
    const full = u.searchParams.get('state') && u.searchParams.get('code_challenge');
    const handle = /^[A-Za-z0-9_-]{16,256}$/.test(u.search.slice(1));
    return full || handle ? u.href : null;
  } catch { return null; }
}

// WHAT CLAUDE IS SHOWING, in a few words, for a refusal and its audit row when no reader here knows
// the screen: the next report from a machine nobody here can see then names it, where "check the
// session" named nothing. Claude draws what it is asking at the BOTTOM of its pane, under a rule
// (the Login box, a dialog, the footer under its prompt), and the top of a pane is its banner, so
// these are the first lines of the last part of the screen that says anything, and its version
// when the banner shows one. Nothing that could be a secret or a name survives: no link (and no
// line a link wrapped onto), no path, no address, no organisation, nothing code-like, and no
// frame or glyph — words only, at most 160 characters.
const RULE = /^\s*[─━]{10,}/;
const LOGIN_TOP = /^▔{10,}\s*$/;   // the Login box's other top edge, known by its title under it
const CODEISH = /^[A-Za-z0-9_\-+/=%.:?&#~@]{24,}$/;
export function screenSaid(pane) {
  const text = String(pane || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = plainBorders(text.split('\n'));
  const parts = [[]];
  const loginTop = (l, i) => LOGIN_TOP.test(l) && lines[i + 1]?.trim() === 'Login';
  lines.forEach((l, i) => { if (RULE.test(l) || loginTop(l, i)) parts.push([]); else parts.at(-1).push(l); });
  const clean = (l) => l
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\S+['’]s (?:Organization|Organisation|Workspace|Team)\b/gi, ' ')
    .replace(/(?:^|\s)(?:~\/|\.{1,2}\/|\/[^\s/]+\/)\S*/g, ' ')
    .replace(/[─━│┃╭╮╰╯┌┐└┘├┤┬┴┼▐▛█▜▝▘▗▖▌▀▄░▒▓▎▏⏺⎿❯›»✻✶✳✢•⏵⏸↓↑←→◐◑◒◓*]+/g, ' ')
    .split(/\s+/).filter(w => w && !CODEISH.test(w)).join(' ')
    .replace(/(?:\s*·)+\s*$|^\s*(?:·\s*)+/g, '').replace(/(?:\s*·){2,}/g, ' ·')
    .replace(/^[\s>|:.,-]+|[\s>|:,-]+$/g, '').trim();
  // A READY PROMPT is named as that, with its footer, and nothing above it: what is above a composer
  // is the conversation, whose words are anybody's, and a refusal is no place for them.
  const prompt = parts.length >= 3 && parts.at(-2).filter(l => l.trim()).length === 1 && /^\s*[❯>]/.test(parts.at(-2).find(l => l.trim()));
  let said = [];
  for (let i = parts.length - 1; i >= (prompt ? parts.length - 1 : 0) && !said.length; i--) {
    said = parts[i].map(clean).filter(l => /[A-Za-z]{2,}/.test(l));
  }
  const version = text.match(/Claude Code v(\d+\.\d+\.\d+)/)?.[1];
  const out = [prompt ? 'at its prompt' : null, ...said.slice(0, 3)].filter(Boolean).join(' · ');
  return `${out}${version ? `${out ? ' ' : ''}(Claude Code ${version})` : ''}`.slice(0, 160).trim();
}
