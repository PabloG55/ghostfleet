// test/helpers/no-real-claude.mjs — the machine's `claude` is out of reach of a helper run by hand,
// as it is out of reach of test/run.sh. Imported first by isolated.mjs, and by every helper that
// starts a fleet-serve without it:
//
//     import './no-real-claude.mjs';
//
// UNDER test/run.sh IT CHANGES NOTHING. The run walled the machine's claude off its PATH before any
// group started (run.sh, "THE SUITE NEVER REACHES THE REAL `claude`"), and a group that hands a
// helper a stub of its own put it first on purpose; walling that off would undo the group's choice.
//
// RUN BY HAND, IT BUILDS THE SAME WALL for this process and everything it starts. A helper run from
// a shell reached the machine's claude, and the one thing that kept a suite run safe was missing:
// isolated.mjs moves the helper into a throwaway HOME, a Claude asked from a home with no account
// answers "not signed in", and the client a browser check drives raises the Claude sign-in by
// itself (web/ui/claude-signin.jsx, on its first open). The daemon then started `claude` in the
// sign-in's pane on the ghosts fleet's tmux server, and the check, ending, removed its folder and
// the server's socket with it: a live claude nothing could reach, working in the worktree the check
// was run from, which is what then kept fleet-stop --reclaim from removing that worktree.
// Measured with a stand-in that answers as the real one does: one hand run of startup-check asked
// it twice whether it was signed in, started it once in the sign-in's pane, and left that server.
//   ABSENT, NOT A STUB, for the reason the suite gives: a stub makes `command -v claude` succeed,
// and every check gated on a claude being installed would run against it instead of skipping.
// Absent, `claude auth status` fails as on CI, the app reads the account as unknown, and nothing
// raises a sign-in. A check that needs the sign-in's pane brings its own stub, after this has run.
//   GF_REAL_CLAUDE_OK=1 is the suite's mark on a start that drives the real binary on purpose
// (run.sh's real_claude), and SUITE_KEEP_REAL_CLAUDE=1 its switch to leave the PATH alone: a helper
// carrying either keeps its PATH.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const holds = (d) => { try { fs.lstatSync(path.join(d, 'claude')); return true; } catch { return false; } };

let wall = '';
if (!process.env.GF_TEST_RUN && process.env.GF_REAL_CLAUDE_OK !== '1' && process.env.SUITE_KEEP_REAL_CLAUDE !== '1' && process.platform !== 'win32') {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  if (dirs.some((d) => d && holds(d))) {
    // Each directory that holds a `claude` is replaced, in place and in order, by one of this
    // helper's own holding a link to every OTHER entry of it, so every other tool stays reachable.
    wall = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostfleet-noclaude.'));
    let n = 0;
    process.env.PATH = dirs.map((d) => {
      if (!d || !holds(d)) return d;
      const sd = path.join(wall, String(++n));
      fs.mkdirSync(sd);
      let names = [];
      try { names = fs.readdirSync(d); } catch {}
      for (const e of names) if (e !== 'claude') { try { fs.symlinkSync(path.join(d, e), path.join(sd, e)); } catch {} }
      return sd;
    }).join(path.delimiter);
    const w = wall;
    process.on('exit', () => { try { fs.rmSync(w, { recursive: true, force: true }); } catch {} });
    process.stderr.write(`no-real-claude.mjs: claude is off this helper's PATH, as it is under test/run.sh\n`);
  }
}
// Where the wall was built, or '' when there was nothing to wall off (and always under the suite).
export const walledAt = wall;
