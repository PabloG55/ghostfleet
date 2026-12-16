// THE PASTE PROMPT, in both shapes Claude has drawn it. Through 2.1.336 it was one line, "Paste code
// here if prompted >". 2.1.350 draws the words on one line and its input's ">" alone on the next
// (test/fixtures/claude-account-login-short-link-*, the same two lines from 56 to 200 columns). Read
// as one line only, a fresh install's sign-in screen was "not asking for a sign-in", so nothing was
// offered while Claude waited at it. Nothing may follow the ">" in either shape: a prompt that
// already holds a paste is not one to type a code into.
const PASTE_PROMPT = /^[ \t]*Paste code here(?: if prompted)?(?:[ \t]+>|[ \t]*\n[ \t]*>)[ \t]*$/m;

// Account errors are engine UI, not mentions of /login in an assistant's prose.
// Join soft wraps within a UI block so narrow terminals keep the same answer.
export function accountLoginReason(pane) {
  const text = String(pane).replace(/\x1b\[[0-9;]*m/g, '');
  if (PASTE_PROMPT.test(text)) return 'Claude account sign-in';
  if (/^\s*Select login method:\s*$/m.test(text) && /Claude account with subscription/.test(text)) return 'Claude account sign-in';
  for (const block of [...text.split('\n'), ...text.split(/\n\s*\n/)]) {
    const line = block.replace(/(\S)\n(?=\S)/g, '$1').replace(/\n\s*/g, ' ').trim();
    if (/^(?:(?:⎿|API Error:)\s*)?(?:API Error:\s*401\s*[·:]\s*)?(?:Not logged in|OAuth token (?:revoked|has expired)|Login expired|Invalid API key)\s*·\s*Please run \/login(?:\s|$)/i.test(line)
      || /^(?:⎿\s*)?(?:API Error:\s*401\s*[·:]\s*)?(?:OAuth token has expired|OAuth refresh token is no longer valid).*Please run \/login/i.test(line)
      || /^Authentication required\s*·\s*Sign in again to continue\s*$/.test(line)) return 'Claude account sign-in';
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
// (claude-logged-out-start-*), so the case is no part of the shape. Only the lines under the
// composer's last rule are read: above it is the conversation, whose words are anybody's. A pane
// with no rule has no composer and no footer. bin/fleet-hibernate's logged_out_footer reads the
// same lines with the same pattern.
export const LOGGED_OUT_FOOTER = /(?:^|\s)Not logged in · (?:Please )?run \/login\s*$/i;
export function loggedOutFooter(pane) {
  const lines = String(pane).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  let last = -1;
  lines.forEach((l, i) => { if (/^─/.test(l)) last = i; });
  return last >= 0 && lines.slice(last + 1).some(l => LOGGED_OUT_FOOTER.test(l));
}
//   NEVER SET UP: a machine where Claude has not run opens on its theme picker, before any sign-in,
// and draws no prompt at all (claude-first-run-theme-*, 2.1.336, 40 to 200 columns). Read by its
// two onboarding lines, each on lines of its own: "Let's get started.", which /theme in a running
// session does not draw, and the picker's question under it, which wraps under 80 columns. And by
// what it does NOT draw: no composer anywhere below them. A resumed conversation redraws what was
// said in it, so a ghost that once quoted this screen has both lines on its pane, with its prompt
// under them.
export function firstRunScreen(pane) {
  const lines = String(pane).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const at = lines.findLastIndex(l => /^\s*Let.{1,3}s get started\.\s*$/.test(l));
  if (at < 0 || lines.slice(at).some(l => /^─/.test(l))) return false;
  return lines.slice(at + 1).join('\n').split(/\n\s*\n/).some(block => /^Choose the text style that looks best with your terminal$/
    .test(block.split('\n').map(l => l.trim()).filter(l => l && !/^To change this later/.test(l)).join(' ')));
}
export const FIRST_RUN = 'Claude first-run setup';
// What keeps a Claude from working for want of an account: a sign-in screen, a signed-out footer,
// or a first run.
export function claudeSigninReason(pane) {
  return accountLoginReason(pane) || (loggedOutFooter(pane) ? 'Claude account sign-in' : null) || (firstRunScreen(pane) ? FIRST_RUN : null);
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
