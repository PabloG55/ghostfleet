#!/usr/bin/env node
// fleet-hold — see bin/fleet-hold for what a hold is and why only the owner releases one.
import { execFileSync } from 'node:child_process';
import { WORDS_MAX, holdLine, readHolds, sameRepo, slugOf, withLock, writeHolds } from '../lib/hold.mjs';

const USAGE = 'fleet-hold add [<owner/name>] <PR number> "<the owner\'s words>" [--branch <name>]\n'
  + '       fleet-hold list\n'
  + '       fleet-hold release [<owner/name>] <PR number>   (the owner only)';
function die(msg, code = 2) { process.stderr.write(`fleet-hold: ${msg}\n`); process.exit(code); }
// Thrown, never exited, from inside the lock: an exit there leaves the lock behind.
class Stop extends Error {}
const locked = (fn) => { try { return withLock(fn); } catch (e) { return die(e.message, 1); } };
const run = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim(); }
  catch { return ''; }
};

const args = process.argv.slice(2);
const pos = [];
let branch = '';
for (let i = 0; i < args.length; i++) {
  const x = args[i];
  if (x === '-h' || x === '--help') { console.log(`usage: ${USAGE}`); process.exit(0); }
  else if (x === '--branch') { branch = args[++i] || die('--branch needs a value'); }
  else if (x.startsWith('--branch=')) branch = x.slice(9);
  else pos.push(x);
}
const verb = pos.shift();

// `<repo> <pr> …` or `<pr> …`: a PR number cannot be read as owner/name, which has a slash.
function repoAndPr() {
  let repo = '';
  if (pos[0] && pos[0].includes('/')) {
    repo = slugOf(pos.shift());
    if (!repo) die('a repo is owner/name');
  } else {
    repo = slugOf(run('git', ['remote', 'get-url', 'origin']));
    if (!repo) die('this checkout has no GitHub remote: say the repo as owner/name');
  }
  const n = String(pos.shift() || '').replace(/^#/, '');
  if (!/^[1-9][0-9]*$/.test(n)) die(`a PR number is needed\n       ${USAGE}`);
  return { repo, pr: Number(n) };
}
function current() {
  const r = readHolds();
  // Never written over: the holds that were in it would be gone.
  if (!r.ok) throw new Stop(`${r.file} cannot be read as holds (${r.why}). Nothing was changed; the owner repairs or removes it.`);
  return r.holds;
}

switch (verb) {
  case 'add': {
    const { repo, pr } = repoAndPr();
    const words = pos.join(' ').replace(/\s+/g, ' ').trim();
    if (!words) die('a hold needs the owner\'s words, verbatim');
    if (words.length > WORDS_MAX) die(`at most ${WORDS_MAX} characters: quote the sentences that set the condition`);
    // Without a branch the push and deploy refusals have nothing to match, so ask GitHub.
    if (!branch) branch = run('gh', ['pr', 'view', String(pr), '-R', repo, '--json', 'headRefName', '-q', '.headRefName']);
    const by = process.env.CLAUDE_FLEET_SLOT
      ? `${process.env.CLAUDE_FLEET_SLOT}${process.env.CLAUDE_FLEET_SOCK ? ` (${process.env.CLAUDE_FLEET_SOCK})` : ''}`
      : (process.env.CLAUDECODE ? 'a Claude session' : 'the terminal');
    locked(() => {
      const holds = current();
      const old = holds.find(h => h.pr === pr && sameRepo(h.repo, repo));
      if (old) throw new Stop(`already held, and a hold is not rewritten: ${holdLine(old)}`);
      writeHolds([...holds, { repo, pr, branch: branch || undefined, words, by, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }]);
    });
    console.log(`held ${repo} PR #${pr}${branch ? ` (branch ${branch})` : ''}: "${words}"`);
    if (!branch) console.log('no branch is recorded (--branch <name>): a push or a deploy of it is not refused, only a merge');
    console.log(`only the owner releases it: ! fleet-hold release ${repo} ${pr}`);
    break;
  }
  case 'list': {
    let holds;
    try { holds = current(); } catch (e) { die(e.message, 1); }
    console.log(holds.length ? holds.map(holdLine).join('\n') : 'no holds');
    break;
  }
  case 'release': {
    const { repo, pr } = repoAndPr();
    const gone = locked(() => {
      const holds = current();
      const hit = holds.find(h => h.pr === pr && sameRepo(h.repo, repo));
      if (hit) writeHolds(holds.filter(h => h !== hit));
      return hit;
    });
    if (!gone) die(`${repo} PR #${pr} is not held (fleet-hold list)`, 1);
    console.log(`released ${repo} PR #${pr}: "${gone.words}"`);
    break;
  }
  default:
    die(`usage: ${USAGE}`);
}
