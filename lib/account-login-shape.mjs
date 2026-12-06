// Account errors are engine UI, not mentions of /login in an assistant's prose.
// Join soft wraps within a UI block so narrow terminals keep the same answer.
export function accountLoginReason(pane) {
  const text = String(pane).replace(/\x1b\[[0-9;]*m/g, '');
  if (/^\s*Paste code here(?: if prompted)? >\s*$/m.test(text)) return 'Claude account sign-in';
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
  return /^\s*Paste code here(?: if prompted)? >\s*$/m.test(String(pane));
}

// tmux -J rejoins only soft wraps; URL extraction never accepts another origin.
export function accountLoginURL(pane) {
  if (!accountLoginPrompt(pane)) return null;
  const raw = String(pane).match(/^https:\/\/\S+/m)?.[0];
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash
      || !['claude.com', 'claude.ai', 'platform.claude.com', 'console.anthropic.com'].includes(u.hostname)
      || !['/cai/oauth/authorize', '/oauth/authorize'].includes(u.pathname)
      || !u.searchParams.get('state') || !u.searchParams.get('code_challenge')) return null;
    return u.href;
  } catch { return null; }
}
