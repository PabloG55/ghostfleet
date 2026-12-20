// lib/ghost-state.mjs — WHERE A GHOST'S BROWSER KEEPS WHAT IS NOT THE GHOST'S (docs/ghosts/browser.md §1).
//
// The browser's profile is the sessions it is signed in with, and its cookies are plaintext at rest:
// the engine runs Chromium with a mock keychain on a Mac and the basic password store on Linux, so
// reading the profile is the same as taking those sessions. Its control socket takes the owner's
// show, hide, frames and input. Neither may sit in the ghost's own folder, where a `grep -r` over its
// own work — normal, and free — would read them into the conversation. So each ghost's are kept here,
// under ghostfleet's own state, one 0700 folder per ghost, and this is the ONE function that says
// where: the engine, fleet-serve (Show, Hide, the roster, removing a ghost), the live view and the
// guard all call it.
//
// THE ROOT is ~/.local/share/ghostfleet/browsers on every platform, from the account's home and
// from nothing else: never $XDG_DATA_HOME. The engine makes its control socket here and fleet-serve
// connects to it, and the two do not share an environment: a service (launchd, a systemd user unit)
// and a login session are started with different variables, so a root that followed one would let a
// setting on one side alone put the socket where the other never looks, and Show, Hide and the
// roster would find no browser with nothing to say why. HOME is still the input, so a test points it
// at a throwaway home and never writes the real one. Not the ghosts home, which a ghost's own reads
// may sweep, and not ~/.config, which is settings. Nothing else spells this root: the guard asks
// stateRoot too, and the suite refuses another spelling of it outside this file.
//
// THE FOLDER is named for the ghost's slug AND when it was made, hashed: a ghost removed and made
// again under the same name starts with a fresh profile instead of the old one's sessions, and the
// name is 16 characters whatever the slug (a slug is up to 40). That length is the point: a unix
// socket's path is held in a fixed-size field, 104 bytes on a Mac with its NUL, and
// <root>/<16>/control.sock is the home plus 63, so a home of up to 40 bytes fits on a Mac
// (/Users/ and a 33-character account name), whatever the ghost is called.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_PARTS = ['ghostfleet', 'browsers'];
// The words a command would have to spell to name the root: the guard refuses them as it refuses
// `.browser` (lib/ghost-guard.mjs SECRET_WORD).
export const STATE_WORD = STATE_PARTS.join('/');
export function stateRoot(env = process.env) {
  return path.join(env.HOME || os.homedir(), '.local', 'share', ...STATE_PARTS);
}
export const stateKey = (slug, created) => crypto.createHash('sha256').update(`${slug}\0${Number(created)}`).digest('hex').slice(0, 16);
// The folder, or null for a ghost with no slug or no date it was made (there is nothing to key it by,
// and two such would share one).
export function stateDir(slug, created, env = process.env) {
  if (typeof slug !== 'string' || !slug || !(Number(created) > 0)) return null;
  return path.join(stateRoot(env), stateKey(slug, created));
}
// The same for a ghost's folder, from its own .ghost.json: what the browser tool has (it is started
// with --dir), read when it starts.
export function stateDirOf(dir, env = process.env) {
  let m = null;
  try { m = JSON.parse(fs.readFileSync(path.join(dir, '.ghost.json'), 'utf8')); } catch {}
  // A ghost's slug is its folder's name (lib/ghosts.mjs list keeps only those whose metadata agrees),
  // so the folder's name is what is hashed, and metadata that names another slug names nothing.
  const slug = path.basename(path.resolve(dir));
  if (!m || typeof m !== 'object' || (m.slug !== undefined && m.slug !== slug)) return null;
  return stateDir(slug, m.created, env);
}
export const PROFILE_OF = (state) => path.join(state, 'profile');
export const SOCK_OF = (state) => path.join(state, 'control.sock');
// The control socket's key for this launch: 32 random bytes, 0600, written once the socket is at its path
// and read by its clients when they call. A process has to read this folder to drive the browser.
export const TOKEN_OF = (state) => path.join(state, 'control.token');
// A socket's path is held in a fixed-size field: 104 bytes on a Mac, 108 on Linux, its NUL included.
export const SOCK_MOST = (platform = process.platform) => (platform === 'darwin' ? 103 : 107);
