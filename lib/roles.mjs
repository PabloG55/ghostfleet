// lib/roles.mjs — the node reader for the ROLE a session was spawned in, and a project's
// standing-rules count. lib/roles.sh is the writer's side and the source of the texts; this
// is for code that only needs to ASK — the ledger's proof-nags (a read-only worker's deliverable
// is a verdict, not a commit, so asking it for a commit is noise), the grid's settings page.
//
//   roleOf(fleetDir, sock, session)  'implementer' | 'verifier' | 'gate'   (absent = implementer)
//   isReadOnlyRole(role)             true for a role that changes nothing in the tree
//   rulesCount(fleetDir, sock)       how many standing rules the project has
//
// CLI, for a shell that would rather not source lib/roles.sh:
//   node lib/roles.mjs of <fleet-dir> <sock> <session>   ->  "<role>\t<readonly|writes>"
//
// THE MARKER IS <fleet-dir>/<sock>.<session>.role, written by fleet-spawn --role, moved by
// fleet-rename and removed by fleet-stop, like the model pin beside it. A marker that does
// not hold a known role reads as implementer — never as read-only, so a typo cannot quietly
// excuse a worker from proving what it built.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';

// Kept in step with ROLES / ROLES_READONLY in lib/roles.sh; the suite compares them.
export const ROLES = ['implementer', 'verifier', 'gate'];
export const READONLY_ROLES = ['verifier', 'gate'];

export function roleOf(fleetDir, sock, session) {
  try {
    const v = fs.readFileSync(path.join(fleetDir, `${sock}.${session}.role`), 'utf8').split('\n')[0].trim();
    if (ROLES.includes(v)) return v;
  } catch {}
  return 'implementer';
}

export function isReadOnlyRole(role) { return READONLY_ROLES.includes(role); }

// The same rule lib/roles.sh rules_list applies: a `#` followed by a space (or nothing) is a
// comment, so `#396 is the owner's` still counts as a rule.
export function rulesCount(fleetDir, sock) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(fleetDir, `${sock}.rules`), 'utf8'); } catch { return 0; }
  return txt.split('\n').filter(l => {
    const t = l.trim();
    if (!t || /^#(\s|$)/.test(t)) return false;
    return t.replace(/^([-*•]|\d+[.)])\s+/, '') !== '';
  }).length;
}

if (isMain(import.meta.url)) {
  const [cmd, dir, sock, session] = process.argv.slice(2);
  if (cmd === 'of' && dir && sock && session) {
    const r = roleOf(dir, sock, session);
    process.stdout.write(`${r}\t${isReadOnlyRole(r) ? 'readonly' : 'writes'}\n`);
  } else {
    process.stderr.write('usage: node lib/roles.mjs of <fleet-dir> <sock> <session>\n');
    process.exit(1);
  }
}
