#!/usr/bin/env node
// ee/ghosts-team/space/claude-first-run.mjs <.claude.json>: Claude Code's first run, completed in
// the config a space's sessions read, so no `claude` started here stops at it. Under the
// ghostfleet Team License (ee/LICENSE). entry.sh runs it on every start of a space.
//
// Claude Code shows its first-run screens (the theme picker, then its notes) to any config with no
// `hasCompletedOnboarding`, logged in or not, and waits there for a key. A ghost's session starts
// with nobody at its keyboard, so it waited until fleet-companion gave up after 30 seconds, and the
// screen showed the picker's last line as the error. `claude auth login --claudeai` (login.mjs)
// writes the login and not this flag, so a space that was connected still stopped at the picker.
//
// MERGED, NEVER REPLACED. Every key already in the file stays as it is: the login (oauthAccount),
// the MCP server install.sh registered, a theme the person picked since. This sets
// hasCompletedOnboarding to true, and a theme only where there is none. A file that does not parse
// as an object is left exactly as it is: writing over it would lose a login to fix a flag. The new
// The folder Claude Code's own sign-in screen opens in (screen.mjs) is marked trusted: it is an empty one
// of ours, and the question about it stood before the menu with "No, exit" chosen. The new
// file is written beside the old one and renamed over it, at 0600, so nothing reads half a file.
import { isMain } from '../../../lib/is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const THEME = 'dark';
// Beside the config's own folder: ~/.cache/ghostfleet-signin.
export const signinFolder = (home) => path.join(home, '.cache', 'ghostfleet-signin');

// { changed, why? }. Never throws for a file it cannot use; says why instead.
export function completeFirstRun(file, folder = signinFolder(path.dirname(path.dirname(file)))) {
  let j = {};
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (raw.trim()) j = JSON.parse(raw);
  } catch (e) {
    if (e.code !== 'ENOENT') return { changed: false, why: e instanceof SyntaxError ? 'not JSON; left as it is' : e.code || 'unreadable' };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { changed: false, why: 'not a JSON object; left as it is' };
  const all = j.projects && typeof j.projects === 'object' && !Array.isArray(j.projects) ? j.projects : {};
  if (j.hasCompletedOnboarding === true && typeof j.theme === 'string' && j.theme && all[folder]?.hasTrustDialogAccepted === true) return { changed: false };
  const next = { ...j, hasCompletedOnboarding: true, ...(typeof j.theme === 'string' && j.theme ? {} : { theme: THEME }),
    projects: { ...all, [folder]: { ...all[folder], hasTrustDialogAccepted: true } } };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { changed: true };
}

if (isMain(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('usage: claude-first-run.mjs <.claude.json>'); process.exit(2); }
  const r = completeFirstRun(file);
  if (r.why) { console.error(`space: Claude's first run not completed in ${file}: ${r.why}`); process.exit(1); }
  if (r.changed) console.log("space: Claude's first run completed");
}
