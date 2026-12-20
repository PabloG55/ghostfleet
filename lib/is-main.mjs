// lib/is-main.mjs: "is this module the script node was asked to run, or was it imported?"
//
//   import { isMain } from '../lib/is-main.mjs';
//   if (isMain(import.meta.url)) { …the command line… }
//
// Every file here that is both a library and a command asks this, and it is the ONE place the
// answer is worked out. Do not write the comparison inline: test/run.sh sweeps the tree for it.
//
// WHY BOTH SIDES ARE REAL PATHS. node resolves the main module through symlinks before it loads
// it, so import.meta.url is the file's real path; process.argv[1] keeps the caller's spelling.
// The two differ whenever any directory on the way is a link: ~/.local/bin/fleet-* pointing into
// the runtime, /tmp on macOS, `cd … && pwd` keeping a linked component, or a home directory that
// is itself a link to the real one after an account rename (/home/old -> /home/new, with the
// install reached through the old spelling). A plain comparison then says "imported", the
// command block never runs, and the process exits 0 having printed nothing, which every shell
// caller reads as an empty answer rather than as the command never having run. Seen as
// `fleet-project set <p> account default` printing a blank line and changing nothing.
//
// The file side goes through fileURLToPath, never `new URL(…).pathname`: a pathname keeps
// percent-escapes, so a checkout under a directory with a space in its name never matched.
// argv[1] falls back to path.resolve when it cannot be realpath'd: under `node -e … <text>`
// argv[1] is the text, and a guard must answer "no" there rather than throw in every importer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export function isMain(metaUrl, argv1 = process.argv[1]) {
  if (!argv1 || !metaUrl) return false;
  let self;
  try { self = fileURLToPath(metaUrl); } catch { return false; }
  return real(argv1) === real(self);
}
