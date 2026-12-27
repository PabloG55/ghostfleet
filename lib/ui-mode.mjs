// lib/ui-mode.mjs — which app a person sees: Ghosts (their ghosts and Settings) or Ghostfleet (all of it).
//
// Pure, and with nothing of Node in it, because every side of the question asks it: fleet-serve, which keeps a
// machine's owner's choice (/api/ui-mode), the web client (web/ui/mode.jsx), the team's, and the suite. The default
// is said here and nowhere else.
//
// NOBODY IS ASKED, AND NOT HAVING CHOSEN IS NOT A CHOICE. Whoever has not chosen gets the default, and nothing is
// written down for them: a default stored as if it had been picked could never be changed for the people it was meant
// for. So a server says both halves, the app to open and whether the person chose it.
export const MODES = ['ghosts', 'ghostfleet'];
export const DEFAULT_MODE = 'ghosts';
export const knownMode = (m) => (MODES.includes(m) ? m : null);

// A server's answer, from what it has stored. `mode` is always an app to open: a client from before the default (one a
// phone still has in its cache) reads it as the choice, and opens there too rather than asking.
export const saysMode = (stored) => ({ mode: knownMode(stored) || DEFAULT_MODE, chosen: knownMode(stored) !== null });

// What one read of it comes to. `said` is the answer, `status` the refusal's, when there was one; with neither, the
// read failed or has not ended. `last` is the app this browser showed last for this machine, or this account.
//   A server from before the default says `mode: null` for somebody who has not chosen: the default, here as there. One
// from before there was a choice has no such address (404), and no ghosts either, so it is Ghostfleet: that is an
// answer. Anything else is a guess, and never Ghostfleet unless it was on the screen last: whoever chose Ghosts would
// be shown the fleet. A guess is only drawn; the read goes on, and what it says is what counts.
export function modeOf({ said = null, status = 0, last = null } = {}) {
  if (said) return { mode: knownMode(said.mode) || DEFAULT_MODE, guess: false };
  if (status === 404) return { mode: 'ghostfleet', guess: false };
  return { mode: knownMode(last) || DEFAULT_MODE, guess: true };
}
