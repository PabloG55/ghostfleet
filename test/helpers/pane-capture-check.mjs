#!/usr/bin/env node
// test/helpers/pane-capture-check.mjs — does lib/pane-capture.mjs read what a capture of its own reads?
//
//     node pane-capture-check.mjs <fixture dir> <scratch dir>     prints `<question> <answer>` lines
//
// Every status the grid draws is read off the text these captures return, so the claim is byte for
// byte, not "the detectors still agree": the same bytes give every reader the same answer, the ones
// written after this too. Each fixture is put in a real pane at two widths, one of them narrow enough
// that tmux wraps rows, which is where the two forms part.
//   Sixty panes at a time: more than one call may carry (tmux 3.7b refuses past 1000 arguments, and
// these are 1140), and few enough that two suites on one machine do not run it out of terminals.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { accountPane, accountPrivacyFile } from '../../lib/account-logins.mjs';
import { accountLoginReason } from '../../lib/account-login-shape.mjs';
import { capturePanes } from '../../lib/pane-capture.mjs';

const [fixtures, dir] = process.argv.slice(2);
const SOCK = 'cfpanecap', AT_ONCE = 60, WIDTHS = [120, 56];
const tmux = (...a) => execFileSync('tmux', ['-u', '-L', SOCK, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const say = (q, a) => console.log(`${q} ${a}`);
const pause = (ms) => new Promise(r => setTimeout(r, ms));
// A check that dies says of what, on a line of its own: without it every row after reads as empty.
process.on('uncaughtException', (e) => { say('ended', `no: ${String(e.stderr || e.message).trim().split('\n')[0]}`); process.exit(1); });

// Kill the server and wait until none answers. A killed server is not a gone one: while it is on its
// way out it closes a new client unanswered, and the next round's first new-session fails with "server
// exited unexpectedly" (every run on 3.4 and 3.6; 3.7b exits too quickly to be caught in it).
async function kill() {
  try { tmux('kill-server'); } catch {}
  for (let i = 0; i < 200; i++) {
    try { tmux('list-sessions'); } catch (e) { if (/no server running|error connecting/.test(e.stderr)) return; }
    await pause(50);
  }
  throw new Error('the killed server never went away');
}

// rows: [name, width, file]. Back once every pane has printed its file and is only waiting.
async function show(rows) {
  await kill();
  for (const [name, w, file] of rows) tmux('new-session', '-d', '-s', name, '-x', String(w), '-y', '50', `cat '${file}'; exec sleep 300`);
  for (let i = 0; i < 200; i++) {
    if (tmux('list-panes', '-a', '-F', '#{pane_current_command}').split('\n').filter(c => c === 'sleep').length === rows.length) return;
    await pause(50);
  }
  throw new Error('the panes never settled');
}

const files = fs.readdirSync(fixtures).filter(f => f.endsWith('.txt'));
const all = WIDTHS.flatMap(w => files.map((f, i) => [`f${i}w${w}`, w, path.join(fixtures, f)]));
let wrong = '', read = 0, wrapped = 0;
for (let at = 0; at < all.length && !wrong; at += AT_ONCE) {
  const rows = all.slice(at, at + AT_ONCE);
  await show(rows);
  const shots = capturePanes(SOCK, rows.map(r => r[0]), dir);
  for (const [name, w, file] of rows) {
    const plain = accountPane(SOCK, name, dir, false), joined = accountPane(SOCK, name, dir), got = shots.get(name);
    if (got?.plain !== plain || got?.joined !== joined) { wrong = `${path.basename(file)} at ${w} columns`; break; }
    read++; if (plain.split('\n').length !== joined.split('\n').length) wrapped++;
  }
}
say('fixtures', wrong ? `differ: ${wrong}` : read === files.length * WIDTHS.length ? 'same' : `only ${read} read`);
say('wrapped', wrapped > 20 ? 'yes' : `only ${wrapped}`);      // or the two forms were never told apart

// A sign-in line tmux wrapped at a space: only the joined form still says it.
const line = path.join(dir, 'line.txt'), other = path.join(dir, 'other.txt');
fs.writeFileSync(line, 'Login expired · Please run /login\n'); fs.writeFileSync(other, 'nothing to see\n');
const long = 'n'.repeat(180);
await show([['narrow', 27, line], ['one', 80, other], ['two', 80, other], ['shut', 80, line], [long, 80, other]]);
const forms = capturePanes(SOCK, ['narrow'], dir).get('narrow');
say('sign-in', `${accountLoginReason(forms.plain) ? 'plain' : ''}${accountLoginReason(forms.joined) ? 'joined' : ''}`);
// tmux stops at the first session that is not there; the ones behind it still have to be read.
say('gone', [...capturePanes(SOCK, ['gone1', 'one', 'gone2', 'gone3', 'two', 'gone4'], dir).keys()].join(','));
// A sign-in being submitted closes its pane to every reader, this one included.
fs.writeFileSync(accountPrivacyFile(dir, SOCK, 'shut'), '');
say('private', [...capturePanes(SOCK, ['one', 'shut', 'two'], dir).keys()].join(','));
// 40 sessions fit the argument count, and names this long are still too many bytes for one call. The
// first of them is the one asked about: a call tmux refuses is taken for its first session being gone.
say('long-names', capturePanes(SOCK, ['two', ...Array(39).fill(long)], dir).has('two') ? 'read' : 'refused');
say('leases-left', fs.readdirSync(dir).filter(f => f.endsWith('.readers')).reduce((n, f) => n + fs.readdirSync(path.join(dir, f)).length, 0));
await kill();
say('no-server', capturePanes(SOCK, ['one'], dir).size);
say('ended', 'yes');
