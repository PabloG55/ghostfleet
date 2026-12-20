#!/usr/bin/env node
// The idle look a ghost's pending restart waits on, fed REAL captured panes taken with attributes
// (capture-pane -e). Each fixture is replayed into a real tmux pane so the look reads it back
// through the real `capture-pane -e`, the way it reads a live one. Prints name \x1f want \x1f got.
//
// The failure it pins: a session that has not had a turn shows Claude's dim `Try "…"` in an EMPTY
// box, a plain capture reads it as typed words, the look is never idle, the restart never happens
// and every message queued behind it waits forever. Both directions are asserted: dim text is
// empty, and the same text typed (not dim) holds the restart.
import './isolated.mjs';
import { reapTmux } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = path.join(root, 'test/fixtures');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-il-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
process.env.TMUX_TMPDIR = tmp;
delete process.env.TMUX;
const sock = 'il';
const tm = (...a) => execFileSync('tmux', ['-L', sock, ...a], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
const G = await import(pathToFileURL(path.join(root, 'lib/ghosts.mjs')).href);
const t = { sock, cfg: path.join(tmp, 'cfg'), profile: 'p', name: 'acme-api', path: tmp };
fs.mkdirSync(path.join(t.cfg, 'fleet'), { recursive: true });

let n = 0;
async function look(fixture) {
  const slug = `g${++n}`;
  tm('new-session', '-d', '-x', '120', '-y', '30', '-s', slug, `cat '${path.join(FIX, fixture)}'; sleep 600`);
  for (let i = 0; i < 30; i++) { if (/bypass|permissions|❯/.test(tm('capture-pane', '-p', '-t', slug))) break; await new Promise(r => setTimeout(r, 100)); }
  await new Promise(r => setTimeout(r, 300));
  return G.idleLook(t, slug);
}
try {
  is('a fresh session (dim `Try "…"` in the box) is idle', true, await look('claude-fresh-placeholder-e.txt'));
  // the same two on Claude 2.1.352, the build a live machine had auto-updated to
  is('Claude 2.1.352: a fresh session is idle', true, await look('claude-352-placeholder-e.txt'));
  is('Claude 2.1.352: typed text holds the restart', false, await look('claude-352-typed-e.txt'));
  is('a dim suggested next prompt is idle', true, await look('claude-composer-suggestion-sgr.txt'));
  is('text typed into the box holds the restart', false, await look('claude-fresh-typed-e.txt'));
  is('...and typed text in a post-turn box', false, await look('claude-composer-typed-live-sgr.txt'));
  is('the placeholder fixture is drawn dim', true, /\x1b\[2mTry/.test(fs.readFileSync(path.join(FIX, 'claude-fresh-placeholder-e.txt'), 'latin1')));
  is('the 2.1.352 placeholder is drawn dim', true, /\x1b\[2mTry/.test(fs.readFileSync(path.join(FIX, 'claude-352-placeholder-e.txt'), 'latin1')));
  is('...and the typed one is not', false, /\x1b\[2m/.test(fs.readFileSync(path.join(FIX, 'claude-fresh-typed-e.txt'), 'latin1')));
} finally { try { tm('kill-server'); } catch {} }
process.stdout.write(rows.join('\n') + '\n');
