#!/usr/bin/env node
// test/helpers/card-screen.mjs — what is on a screen of cards (the grid, or Projects)?
//
//     node card-screen.mjs <tmux socket> fits [want]    -> `ok <cards>`, or what is wrong
//     node card-screen.mjs <tmux socket> sel  [want]    -> the title of the selected card
//     node card-screen.mjs <tmux socket> at '<title>'   -> `<x> <y>`, a cell inside that card
//     node card-screen.mjs <tmux socket> walk <key> '<title>' <cards>
//                                                       -> `kept`, or the first frame that was not
//     node card-screen.mjs <tmux socket> settle         -> `settled` once every key sent is handled
//
// Read off the SCREEN, by where the borders are, so a row can ask whether a frame fits without
// repeating the arithmetic that drew it. `fits` is the whole claim: the header is on the first row,
// the key help is one line and the last one, no card is cut and every border is on its column. The
// number it prints is the cards drawn plus the ones the screen says are above and below, which is
// all of them, or the screen is not saying where the rest are.
//   A frame is drawn after its key, not with it, so a question with a `want` is asked again until the
// answer is that, for fifteen seconds. `walk` presses one key at a time until the card named is
// selected, and every frame on the way has to fit and show the card the cursor is on. It is one
// process for the whole walk: one per key is most of a minute of starting node.
//   HOW LONG A KEY TAKES SAYS NOTHING ABOUT WHETHER IT WAS HANDLED. A refresh reads no key, and when
// one started a few programs for each of forty sessions it was a second on a fast machine, and long
// enough on a CI runner that a walk giving each key three seconds called a late one ignored. The grid
// asks once for all of them now; Projects still asks for each, and a runner is still slow. So before `walk`
// says a key did nothing it asks `settled`, which sends one more, `/`: keys are handled in order, and
// once that one's prompt is up the others have been.
import { spawnSync } from 'node:child_process';
import { cellWidth } from '../../web/grid.js';

const [sock, ask, ...args] = process.argv.slice(2);
const tmux = (...a) => spawnSync('tmux', ['-L', sock, ...a], { encoding: 'utf8' }).stdout || '';
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const CARD = 33;                                      // a card's 32 columns and the gap after it

function read() {
  // each row as cells: { ch, rev }, a double-width character taking two
  const rows = tmux('capture-pane', '-e', '-p').replace(/\n$/, '').split('\n').map((line) => {
    const cells = []; let rev = false;
    for (const t of line.split(/(\x1b\[[0-9;]*m|\x1b\]8;[^\x1b\x07]*(?:\x1b\\|\x07)|[\x0e\x0f])/)) {
      const m = /^\x1b\[([0-9;]*)m$/.exec(t);
      if (m) { for (const p of (m[1] || '0').split(';').map(Number)) { if (p === 7) rev = true; else if (p === 0 || p === 27) rev = false; } continue; }
      if (/^[\x1b\x0e\x0f]/.test(t)) continue;
      for (const ch of t) { const w = cellWidth(ch); if (!w && cells.length) cells[cells.length - 1].ch += ch; for (let i = 0; i < w; i++) cells.push({ ch: i ? '' : ch, rev }); }
    }
    return cells;
  });
  const text = rows.map(r => r.map(c => c.ch).join('').trimEnd());
  const cards = [];                                   // by their top left corners
  rows.forEach((r, y) => r.forEach((c, x) => {
    if (c.ch !== '╭') return;
    const rule = r.slice(x + 1, x + CARD - 2).map(k => k.ch).join('');
    cards.push({ x, y, title: rule.replace(/^─ /, '').replace(/ ?─*$/, ''), sel: r[x + 5]?.rev === true });
  }));
  return { rows, text, cards };
}
const sel = ({ cards }) => cards.filter(c => c.sel).map(c => c.title).join('|') || 'none';
function fits({ rows, text, cards }) {
  const wrong = [], ship = /▄▄▄▄▄▄/.test(text[0]);      // its mast is a space on white in Apple's Terminal
  if (!/^ ghostfleet /.test(text[0]) && !(ship && text.slice(0, 8).some(l => /ghostfleet/.test(l)))) wrong.push('the header is not on the first row');
  const last = text.findLastIndex(l => l);
  if (!(/⏎\/1-9/.test(text[last]) && /(q\/` back|⌃C ⌃C quit)$/.test(text[last]))) wrong.push('the key help is not one line at the end');
  const at = (x, y) => rows[y]?.[x]?.ch;
  for (const c of cards) if (at(c.x, c.y + 4) !== '╰') wrong.push(`${c.title} is cut`);
  rows.forEach((r, y) => r.forEach((c, x) => {
    if (c.ch === '╰' && at(x, y - 4) !== '╭') wrong.push(`row ${y + 1} ends a card that has no top`);
    if ('╭╰'.includes(c.ch || ' ') && x % CARD !== 1) wrong.push(`a left corner at column ${x + 1} of row ${y + 1}`);
    if ('╮╯'.includes(c.ch || ' ') && x % CARD !== CARD - 1) wrong.push(`a right corner at column ${x + 1} of row ${y + 1}`);
  }));
  const says = text.join('\n'), off = (re) => Number(re.exec(says)?.[1] || 0);
  return wrong.length ? [...new Set(wrong)].slice(0, 3).join('; ') : `ok ${cards.length + off(/↑ (\d+) more above/) + off(/↓ (\d+) more below/)}`;
}
async function until(f, good, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { const got = f(read()); if (good(got) || Date.now() > end) return got; await pause(25); }
}
// `/` and Esc leave the selection where it is, on both screens.
async function settled() {
  const asking = ({ text }) => /type part of/.test(text.join('\n'));
  tmux('send-keys', '/');
  if (!await until(asking, a => a, 30000)) return false;
  tmux('send-keys', 'Escape');
  return !await until(asking, a => !a, 30000);
}

if (ask === 'at') {
  const c = read().cards.find(k => k.title.replace(/^\d /, '') === args[0]);
  console.log(c ? `${c.x + 10} ${c.y + 2}` : 'not on the screen');
} else if (ask === 'walk') {
  const [key, title, count] = args;
  let was = sel(read()), said = 'kept';
  for (let n = 0; was !== title && said === 'kept'; n++) {
    tmux('send-keys', key);
    // The selection and the frame are read from one capture, which may still be the frame before, or one
    // half drawn: the new selection on top and the old cards under it. So the capture taken is the first
    // that moved AND fits, and one that moved and never fits is what the last capture of the six seconds says.
    const look = (s) => `${sel(s)}\n${fits(s)}`, moved = (g) => !g.startsWith(`${was}\n`) && !g.startsWith('none\n');
    let got = await until(look, (g) => moved(g) && g.endsWith(`\nok ${count}`), 6000);
    if (!moved(got)) got = await settled() ? look(read()) : 'none\nno key is answered';
    const [now, fit] = got.split('\n');
    if (now === was || now === 'none' || fit !== `ok ${count}`) said = `after '${was}': selected ${now}, ${fit}`;
    else if (n > 60) said = `never got to ${title}`;
    was = now;
  }
  console.log(said);
} else if (ask === 'settle') {
  console.log(await settled() ? 'settled' : 'no key is answered');
} else {
  const f = ask === 'sel' ? sel : fits;
  console.log(args[0] == null ? f(read()) : await until(f, g => g === args[0]));
}
