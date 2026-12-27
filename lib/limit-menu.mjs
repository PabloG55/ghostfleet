// lib/limit-menu.mjs: Claude Code's own menu at a usage limit, and the one key that puts it away.
//
// SOMEBODY SCHEDULES "continue" FOR THE RESET AND GOES TO SLEEP. Claude 2.1.354 had a menu open by then,
// "What do you want to do?", with "Stop and wait for limit to reset" highlighted. The Enter behind the word
// chose that, the word was lost, and what sent it said "sent".
//   Measured, the installed claude on a model that answers "limit reached":
//     - it opens by itself when the reset is more than a day away, a weekly limit, and for a 5-hour one when
//       Claude's own "continue automatically" is off. With that on, Claude goes on alone and there is no menu;
//     - it stays up past the reset, for as long as nobody answers it;
//     - letters do nothing. Enter and "1" stop and wait. "2" has Claude continue by itself. The rest change
//       the plan or start to spend;
//     - Escape puts it away and decides nothing, 60 ms after it was drawn as well as later, and the words that
//       were in the input box are still there;
//     - a prompt the mod submits is held back for as long as it is up.
//
// SO ESCAPE, AND ONLY HERE. On any other question Escape is an answer, a No. So the menu is known by its
// question AND by that answer, each to the letter, on the pane as it is now (lib/permission-dialog.mjs): a
// session that quotes it has an input box below. And every Escape has a look before it: behind the menu, one
// would stop the continue Claude has set for itself, and two open the list of earlier messages.
import { execFileSync } from 'node:child_process';
import { promptOn } from './permission-dialog.mjs';
import { isMain } from './is-main.mjs';

export const LIMIT_ASKS = 'What do you want to do?';
const WAITS = 'Stop and wait for limit to reset';
export function onLimitMenu(pane) {
  const p = promptOn(pane);
  return !!p && p.kind === 'menu' && p.question === LIMIT_ASKS && p.options.some(o => o.label === WAITS);
}

// The lines above the menu, which end as the conversation does. [] where it is not up.
export function aboveLimitMenu(pane) {
  if (!onLimitMenu(pane)) return [];
  const lines = String(pane).split('\n');
  let i = lines.findLastIndex(l => l.trim() === LIMIT_ASKS) - 1;
  while (i >= 0 && /^\s*▔*\s*$/.test(lines[i])) i--;
  return lines.slice(0, i + 1);
}

const nap = (ms) => new Promise(r => setTimeout(r, ms));
export const GONE_MS = 3000;
// One word: `none` it was not up; `closed`; `stays`, after two tries; `unread` the pane could not be read.
// Gone is believed on the second reading, so a pane caught between two drawings gets no words typed at it.
export async function closeLimitMenu(read, press, { clock = Date.now, sleep = nap } = {}) {
  let pane = await read();
  if (pane == null) return 'unread';
  if (!onLimitMenu(pane)) return 'none';
  for (let tries = 0; tries < 2; tries++) {
    await press('Escape');
    for (let t0 = clock(), gone = 0; clock() - t0 < GONE_MS;) {
      await sleep(100);
      if ((pane = await read()) == null) return 'unread';
      gone = onLimitMenu(pane) ? 0 : gone + 1;
      if (gone === 2) return 'closed';
    }
    if (!onLimitMenu(pane)) return 'closed';
  }
  return 'stays';
}

// limit-menu.mjs <sock> <session>: puts it away and says the word. Exit 1 when it stays. For lib/limit-menu.sh.
if (isMain(import.meta.url)) {
  const [sock, session] = process.argv.slice(2);
  const tmux = (...a) => { try { return execFileSync('tmux', ['-u', '-L', sock, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const said = await closeLimitMenu(() => tmux('capture-pane', '-p', '-t', session), (k) => tmux('send-keys', '-t', session, k));
  process.stdout.write(said + '\n');
  process.exitCode = said === 'stays' ? 1 : 0;
}
