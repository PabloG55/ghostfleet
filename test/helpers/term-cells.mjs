#!/usr/bin/env node
// test/helpers/term-cells.mjs — what a terminal's output PAINTS, whatever it is written with.
//
//     node term-cells.mjs ship < <tmux capture-pane -e -p>   -> the banner's picture, `#` and `.`,
//                                                                two rows a line
//
// A full block, a space on a background and a reversed half are three ways to write the same cell,
// and which one is used depends on the terminal (lib/pair-qr.mjs). A row that compares characters
// says two equal pictures differ, so these read each cell as the colour of its upper and its lower
// half. `glyphs` is for the other question: a block the font draws short is still in the output.
const HALVES = { ' ': 'bb', '█': 'ff', '▀': 'fb', '▄': 'bf' };

// rows of { ch, top, bot }: a colour is '231' (of the 256), 'r,g,b', a named one's SGR number, or 'fg'/'bg' for the
// terminal's own. A character that is no block is its background: what is written there is not a picture.
export function cellsOf(out) {
  let fg = 'fg', bg = 'bg', rev = false;
  return out.split('\n').map((line) => {
    const cells = [];
    for (const t of line.split(/(\x1b\[[0-9;]*m)/)) {
      const m = /^\x1b\[([0-9;]*)m$/.exec(t);
      if (!m) { for (const ch of t) { const [f, b] = rev ? [bg, fg] : [fg, bg], h = HALVES[ch] || 'bb'; cells.push({ ch, top: h[0] === 'f' ? f : b, bot: h[1] === 'f' ? f : b }); } continue; }
      const p = m[1].split(/[;:]/).map(Number);
      for (let i = 0; i < p.length; i++) {
        const n = p[i];
        if (n === 38 || n === 48) {
          const c = p[i + 1] === 5 ? String(p[i + 2]) : p.slice(i + 2, i + 5).join(',');
          i += p[i + 1] === 5 ? 2 : 4;
          if (n === 38) fg = c; else bg = c;
        } else if (n === 0) { fg = 'fg'; bg = 'bg'; rev = false; } else if (n === 7) rev = true; else if (n === 27) rev = false;
        else if (n === 39) fg = 'fg'; else if (n === 49) bg = 'bg';
        else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) fg = `sgr${n}`; else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) bg = `sgr${n}`;
      }
    }
    return cells;
  });
}

// The QR in a command's output: the lines where every cell is black or white and nothing is left to
// the theme. `m` is rows of booleans (true = dark), one column by half a line each, so a module of
// one column by half a line and one of two columns by a whole line are both square in it.
const INKS = ['16', '231'];
export function qrIn(out) {
  const at = [], lines = [];
  cellsOf(out).forEach((r, i) => { if (r.length > 20 && r.every((c) => INKS.includes(c.top) && INKS.includes(c.bot))) { at.push(i); lines.push(r); } });
  const m = lines.flatMap((r) => [r.map((c) => c.top === '16'), r.map((c) => c.bot === '16')]);
  return { m, at, lines, width: lines[0]?.length || 0, glyphs: [...new Set(lines.flat().map((c) => c.ch))].sort().join('') };
}

if (process.argv[2] === 'ship') {
  let s = ''; for await (const d of process.stdin.setEncoding('utf8')) s += d;
  for (const r of cellsOf(s).slice(0, 8)) for (const h of ['top', 'bot']) console.log(Array.from({ length: 34 }, (_, x) => (r[x]?.[h] === '231' ? '#' : '.')).join(''));
}
