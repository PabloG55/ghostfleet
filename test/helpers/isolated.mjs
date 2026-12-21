// test/helpers/isolated.mjs — import this FIRST in a helper that can reach a library which keeps
// state under a home directory:
//
//     import './isolated.mjs';
//
// UNDER test/run.sh IT CHANGES NOTHING. The run already has a HOME of its own and has dropped the
// caller's fleet variables, so every store resolves into the run folder; a group that gives one
// command a HOME of its own keeps it.
//
// RUN BY HAND, FROM A SHELL WHOSE HOME IS THE OWNER'S, it moves HOME into a throwaway folder before
// any library loads, and drops each store variable (test/helpers/stores.mjs) that points inside
// the owner's home — a fleet session exports its own CLAUDE_FLEET_DIR, CLAUDE_CONFIG_DIR and
// projects file, and a helper started from one inherits them. Every store then resolves into the
// throwaway, which is removed when the helper exits (one killed by a signal leaves it in the
// temp dir, where it holds nothing of the owner's).
//   It happened: a helper started its own fleet-serve with a throwaway GHOSTFLEET_CONNECT_DIR and
// then registered a client in its OWN process, which had no such variable — so the client and its
// token went into the owner's real connect store. Setting the variable inside the helper is not
// enough in general: static imports run before the helper's first line, and a library that reads its
// directory when it loads has already read the real one. An import is the only thing that runs
// first, which is why this is a module and not a function.
//   WHY IT DROPS THE VARIABLES INSTEAD OF SETTING THEM: a helper that gives its children a HOME of
// their own expects their stores to follow it, and a store variable inherited from here would
// beat that HOME. With the variables gone, a hand run resolves exactly as a suite run does.
//   "The owner's home" is the passwd entry, which HOME cannot move: os.homedir() honours HOME, so
// a check against it would wave through the real one whenever HOME pointed somewhere else.
//   test/run.sh's group "the owner's stores are out of reach" checks that every helper which can
// reach a store imports this before anything else, and watches it move a HOME that stands in for
// the owner's (GF_ISOLATED_ALSO_OWNER, below).
//   A THROWAWAY HOME IS A CLAUDE WITH NO ACCOUNT. The machine's claude, asked from one, says "not
// signed in", and a browser check's client then raises the Claude sign-in and starts that claude in
// a pane. So the machine's claude goes off PATH first, as it is off the suite's (no-real-claude.mjs).
import './no-real-claude.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STORES, AGENTS, BASES } from './stores.mjs';

// A path as the filesystem will resolve it, for one that need not exist yet: the nearest existing
// ancestor through realpath, the rest appended — so /tmp and /private/tmp are one place.
const canon = (p) => {
  let a = path.resolve(p), rest = '';
  while (!fs.existsSync(a)) { const up = path.dirname(a); if (up === a) break; rest = path.join(path.basename(a), rest); a = up; }
  try { return path.join(fs.realpathSync(a), rest); } catch { return path.resolve(p); }
};
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);

let real = '';
try { real = canon(os.userInfo().homedir); } catch {}
export const realHome = real;
// A folder a test made is never the owner's, even on a machine whose temp dir is inside the home.
const scratch = [os.tmpdir(), process.env.GF_TEST_RUN].filter(Boolean).map(canon);
// GF_ISOLATED_ALSO_OWNER names one more home to treat as the owner's, so the suite can watch this
// move a HOME without handing a helper the real one. It can only ADD a home to protect: the
// passwd entry stays one whatever it says.
const also = process.env.GF_ISOLATED_ALSO_OWNER ? canon(process.env.GF_ISOLATED_ALSO_OWNER) : '';
const isOwner = (h) => !!h && (h === real || h === also);
const owners = (v) => {
  if (!v) return false;
  const c = canon(v);
  return (!!also && inside(c, also)) || (!!real && inside(c, real) && !scratch.some(t => inside(c, t)));
};

// NOT ON WINDOWS. os.homedir() there is USERPROFILE, which every PowerShell child reads for its own
// profile, and the one helper that runs there (screen-windows-check, on a CI runner's desktop) has
// no owner's stores to reach: the fleet's state lives on the POSIX side.
let moved = '';
if ((real || also) && process.platform !== 'win32') {
  if (isOwner(canon(os.homedir()))) {
    moved = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostfleet-helper.'));
    const home = path.join(moved, 'home');
    fs.mkdirSync(home);
    process.env.HOME = home;
    const dir = moved;
    process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  }
  const dropped = [];
  for (const name of [...STORES, ...AGENTS].map(s => s.env).concat(BASES.filter(b => b !== 'HOME'))) {
    if (owners(process.env[name])) { delete process.env[name]; dropped.push(name); }
  }
  if (moved || dropped.length) {
    process.stderr.write(`isolated.mjs: not the owner's stores — ${moved ? `HOME is ${path.join(moved, 'home')} until this exits` : 'HOME kept'}${dropped.length ? `; dropped ${dropped.join(' ')}` : ''}\n`);
  }
}
// Where this process's HOME went, or '' when it was not the owner's to begin with.
export const isolatedTo = moved;
