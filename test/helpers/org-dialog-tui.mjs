// test/helpers/org-dialog-tui.mjs — a stand-in for a Claude Code session, for the paths that type
// into a pane. It draws what it is told to, writes down every key it is sent, and does with them
// what Claude Code does on this dialog: Enter takes the highlighted row, which starts on "Exit
// Claude Code" ("Go Back" on the second screen), and Escape quits.
//
//     node org-dialog-tui.mjs <log> <mode> <fixture>
//       dialog   the dialog is up from the start
//       paste    an empty input box; the dialog comes up as soon as anything is put in it
//       enter    ...and here at the Enter, which is when a real one comes up
//       idle     an empty input box that takes what it is given
//       quote    the same, under a conversation that quotes the whole dialog
//       limit    a passed usage limit in the conversation, and the dialog under it
//
// The log has one line per key: PASTE <text>, ENTER, ESC, UP, DOWN, KEY <c>; and what they came to:
// QUIT when the session ended, CHOSE <row>, RAN <prompt>.
import fs from 'node:fs';
const [log, mode, fixture] = process.argv.slice(2);
const note = (s) => fs.appendFileSync(log, `${s}\n`);
const text = fs.readFileSync(fixture, 'utf8').replace(/\n+$/, '').split('\n');
const ROW = /^\s*(?:❯\s+)?(?:Exit Claude Code$|Change login$|Copy to |Continue, and|Continue$|Go Back$)/;
const width = process.stdout.columns || 80;
const say = (lines) => process.stdout.write('\x1b[2J\x1b[H' + lines.join('\r\n'));
let up = mode === 'dialog' || mode === 'limit', typed = '';
const rows = text.map((l, i) => (ROW.test(l) ? i : -1)).filter(i => i >= 0);
let sel = rows.findIndex(i => /❯/.test(text[i]));
const above = mode === 'quote' ? ['⏺ The capture says:', '', ...text.map(l => `  ${l}`.slice(0, width)), '', '✻ Sautéed for 12s', '']
  : mode === 'limit' ? ['❯ go on', '', "  ⎿  You've hit your session limit · resets 1am (UTC)", ''] : ['⏺ Ready.', ''];
const draw = () => {
  if (!up) return say([...above, '─'.repeat(width), `❯ ${typed}`, '─'.repeat(width), '  ~/code/acme-api']);
  say([...(mode === 'limit' ? above : []), ...text.map((l, i) => {
    if (/^▔+$/.test(l)) return '▔'.repeat(width);
    const k = rows.indexOf(i);
    return k < 0 ? l : l.replace(/^(\s*)(?:❯ | {2})/, (_, pad) => `${pad}${k === sel ? '❯ ' : '  '}`);
  })]);
};
const quit = (why) => { note(`QUIT ${why}`); process.exit(0); };
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?2004h');
draw();
process.stdin.on('data', (b) => {
  for (const k of String(b).match(/\x1b\[200~[\s\S]*?\x1b\[201~|\x1b[[O][AB]|\x1b|[\s\S]/g) || []) {
    const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(k);
    if (paste) { note(`PASTE ${paste[1]}`); if (!up) typed += paste[1]; if (mode === 'paste') up = true; }
    else if (k === '\r' || k === '\n') {
      note('ENTER');
      const row = text[rows[sel]].replace(/^[\s❯]+/, '');
      if (up) { if (row === 'Exit Claude Code') quit(row); note(`CHOSE ${row}`); up = false; }
      else if (mode === 'enter') up = true;
      else if (typed) { note(`RAN ${typed}`); typed = ''; }
    } else if (/^\x1b[[O]A$/.test(k)) { note('UP'); sel = Math.max(0, sel - 1); }
    else if (/^\x1b[[O]B$/.test(k)) { note('DOWN'); sel = Math.min(rows.length - 1, sel + 1); }
    else if (k === '\x1b') { note('ESC'); if (up) quit('esc'); typed = ''; }
    else { note(`KEY ${k}`); if (!up) typed += k; if (mode === 'paste') up = true; }
    draw();
  }
});
