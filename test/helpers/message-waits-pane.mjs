#!/usr/bin/env node
// The pane message-waits-check.mjs types at: a capture of a question that a key answers, and then an input box.
// message-waits-pane.mjs <capture> <log> <question|box|later|stuck>; every key that counts is a line in the log.
import fs from 'node:fs';

// later asks its question once words are in the box
// Claude's limit menu takes the keys it was measured to take (lib/limit-menu.mjs); stuck does not close.
const [, , file, log, mode] = process.argv, rule = '─'.repeat(60);
const menu = /limit-menu/.test(file);
let asking = mode === 'question' || mode === 'stuck', later = mode === 'later', typed = '';
const say = (l) => fs.appendFileSync(log, l + '\n');
const paint = () => process.stdout.write('\x1b[2J\x1b[H' + (asking ? fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-(process.stdout.rows - 1)).join('\r\n') : `${rule}\r\n❯ ${typed}\r\n${rule}\r\n  acme-api`));
process.stdin.setRawMode(true); paint();
process.stdin.on('data', (b) => { for (const k of b.toString('utf8')) {
  if (asking && k === '\x1b') { say('Escape'); asking = !menu || mode === 'stuck'; }
  else if (asking && menu) { if (k === '\r' || /\d/.test(k)) { say(`chosen by ${k === '\r' ? 'Enter' : k}`); asking = false; } }
  else if (asking) { if (k === '\r' || k === '1') { say(`answered by ${k === '1' ? 'its number' : 'Enter'}`); asking = false; } }
  else if (k === '\r') { say(`sent: ${typed}`); typed = ''; }
  else { typed += k; if (later) { later = false; setTimeout(() => { asking = true; paint(); }, 0); } }
} paint(); });
setInterval(() => {}, 60000);
