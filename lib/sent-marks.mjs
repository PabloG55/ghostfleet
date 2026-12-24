// lib/sent-marks.mjs — what the fleet put in a session's box, kept on that session itself.
//
// THE FAILURE THIS IS FOR. A file the PERSON names in a message is fetched from the paired machine
// (lib/named-files.mjs), and a file a worker, a lead or a schedule names is not. But a send that is
// pasted lands in the same box a person types in, and Claude Code calls both `composer`. The marks
// the fleet already kept beside its records are files: one that could not be written, or was read
// under a session's old name, is a sent message that reads as a typed one.
//
// SO THE MARK TRAVELS WITH THE PASTE. It is an option on the tmux session, set in the SAME tmux
// command as the paste (`set-option … \; paste-buffer …`): if it cannot be set, tmux stops there
// and nothing is pasted. No disk is involved. It moves with the session when that is renamed, and
// goes with the pane when the session is restarted, which is also when the box is emptied; a draft
// put back after a sleep is marked again by what puts it back (lib/draft-relay.mjs).
//
// ONE OPTION FOR EACH SEND, never a list in one option: two sends queued together would each read
// the list, add themselves and write it back, and the second would write the first one away.
//
//   @fleet_sent_<epoch ms>_<digest>_<kind>_<route>
//     digest  12 hex digits of the words with their whitespace folded (lib/know-recall.mjs digest12)
//     kind    who it is from, as on a delivery: brief, nudge, explain, owner; `draft` for a box refilled
//     route   `paste` went into the box; `mod` was submitted as a prompt of its own and never was
//
// The shell half, for the three commands that write into a pane, is lib/sent-mark.sh. Both write
// only when the words could name a path and this machine is paired: nothing else reads them.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { digest12 } from './know-recall.mjs';
import * as P from './peers.mjs';

const TMUX_MS = 1500;
const MARK = /^@fleet_sent_(\d{10,16})_([0-9a-f]{12})_([a-z]+)_(paste|mod)$/;
export const couldName = (text) => /[/~]/.test(String(text ?? ''));

// Is this machine paired with anything? A file that does not parse pairs with nothing.
export function peersHere(env = process.env) {
  const file = P.peersFile(P.serveConfig(env));
  if (!fs.existsSync(file)) return { peers: [], self: '' };
  try { const v = P.loadPeers(file); return { peers: v.peers, self: P.selfLabel(v) }; } catch { return { peers: [], self: '' }; }
}

// The session's marks, and when a key last came from a terminal attached to it. One tmux call, in
// that order on purpose: `=` is exact, and `show-options` cannot take it (it answers empty), so the
// has-session in front is what stops a session that has gone from being answered for by another
// whose name begins the same way.
export function readSession(sock, slot) {
  return new Promise((resolve) => {
    execFile('tmux', ['-u', '-L', sock, 'has-session', '-t', `=${slot}`, ';',
      'list-clients', '-t', `=${slot}`, '-F', 'client\t#{client_activity}\t#{client_control_mode}', ';',
      'show-options', '-t', slot], { timeout: TMUX_MS, encoding: 'utf8', maxBuffer: 4 << 20 }, (err, out) => {
      if (err) return resolve({ ok: false, keys: [], marks: [] });
      const keys = [], marks = [];
      for (const line of out.split('\n')) {
        const c = /^client\t(\d+)\t([01])$/.exec(line);
        // A control client is a program (the web client's terminal is one), and has no keyboard.
        if (c) { if (c[2] === '0') keys.push(Number(c[1]) * 1000); continue; }
        const name = line.split(' ')[0], m = MARK.exec(name);
        if (m) marks.push({ name, ms: Number(m[1]), digest: m[2], kind: m[3], route: m[4] });
      }
      resolve({ ok: true, keys, marks });
    });
  });
}

export function takeMarks(sock, slot, names) {
  if (!names.length) return Promise.resolve();
  const argv = names.flatMap((n, i) => [...(i ? [';'] : []), 'set-option', '-u', '-t', slot, n]);
  return new Promise(r => execFile('tmux', ['-u', '-L', sock, ...argv], { timeout: TMUX_MS }, () => r()));
}

// Marks words about to be put in a box by something that is not tmux (the draft's refill). False
// when it could not be, and then they must not go in.
export function markBox(sock, slot, text, kind = 'draft', env = process.env) {
  if (!couldName(text) || !peersHere(env).peers.length) return true;
  try {
    execFileSync('tmux', ['-L', sock, 'set-option', '-t', slot, `@fleet_sent_${Date.now()}_${digest12(text)}_${kind}_paste`, '1'],
                 { timeout: TMUX_MS, stdio: 'ignore' });
    return true;
  } catch { return false; }
}
