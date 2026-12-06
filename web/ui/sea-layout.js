// web/ui/sea-layout.js — where each fleet sits on the home sea, how its boats sail together, and
// what a search on the sea matches. Framework-free, like order.js and keys.js, so the suite reads
// it without a build.
//
// A FLEET'S PLACE IS ITS NAME'S, NOT THE LIST'S. The board it replaces sorted fleets by what they
// were doing, so a fleet that started working jumped the queue and every fleet under it moved: a
// person who knew where a project was had to read the list again on every poll. On the sea a
// fleet sits in one cell of a hex plane, chosen from a hash of the project's address, and nothing
// that changes while the app is open (states, counts, the order the daemon lists projects in)
// takes part in choosing it.
//   The cells are numbered in rings out from the middle (one cell, then six, then twelve...). A
// project asks for the inner rings first, starting at an offset its own hash picks inside each
// ring, so the fleets stay together around the middle instead of spreading across an empty sea,
// and the ones that spill outward spread round the ring rather than piling up on one side.
//   Two projects can want the same cell. They are settled in hash order, which every device
// agrees on, so the same set of projects is drawn the same way everywhere. A project that
// arrives later would settle by that order too and could take a cell another fleet had, moving
// it, so THE CELL EACH FLEET WAS GIVEN IS REMEMBERED in this browser (`place(names, memory)`) and
// a remembered fleet keeps its cell before anyone new is placed: a new project takes a free cell
// and nothing that was on the sea moves. A project that leaves frees its cell for the next one.

// One cell: wide enough for the largest formation below beside its neighbour's, with room for
// the jitter that keeps the plane from reading as a grid.
export const CELL_W = 360;
export const CELL_H = 270;
const JX = 24, JY = 16;                     // a fleet's offset inside its cell, at most
const MAX_W = CELL_W - 2 * JX - 64;         // a formation's widest, with a gap to its neighbour
const MAX_H = CELL_H - 2 * JY - 70;         // ...and tallest, with room for the flag above it

// FNV-1a: fast, no dependencies, and the same number on every engine.
export function hash32(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// The hex plane, in axial coordinates. Ring r holds 6r cells; cell 0 is the middle.
const STEPS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const ringStart = (r) => (r === 0 ? 0 : 1 + 3 * r * (r - 1));
const ringSize = (r) => (r === 0 ? 1 : 6 * r);
export function cellAxial(index) {
  if (index === 0) return [0, 0];
  let r = 1;
  while (ringStart(r + 1) <= index) r++;
  let i = index - ringStart(r);
  let q = -r, s = r;                        // the ring's first cell: r steps along direction 4
  for (let side = 0; side < 6; side++) {
    for (let j = 0; j < r; j++) {
      if (i === 0) return [q, s];
      q += STEPS[side][0]; s += STEPS[side][1]; i--;
    }
  }
  return [q, s];
}
// A cell's middle on the plane, in world pixels.
//   A TALL SEA (a phone held upright) is the same plane turned a quarter: the cells' rows become
// its columns, so a fleet keeps its cell and its neighbours, and only the axis they run along
// changes. Laid out wide, five fleets in two rows on a 393-pixel screen were fitted into a band a
// fifth of its height, and a boat was drawn eleven pixels long. Its boats still face the way they
// sail: only where each fleet sits turns, never the fleet. Its columns are as far apart as the
// widest formation needs beside the one half a row lower, and its rows as a cell is tall.
export const TALL_W = MAX_W + 2 * JX + 24;
export function cellCenter(index, tall = false) {
  const [q, r] = cellAxial(index);
  return tall ? [TALL_W * r, CELL_H * (q + r / 2)] : [CELL_W * (q + r / 2), CELL_H * r];
}
// One row of the plane, for reading it row by row: a tall sea's columns are half a row apart.
export const rowH = (tall) => (tall ? CELL_H / 2 : CELL_H);

// The cells a project asks for, best first: ring by ring outward, each ring from its own offset.
function* wants(name) {
  for (let r = 0; r < 64; r++) {
    const n = ringSize(r), off = hash32(`${name}#${r}`) % n;
    for (let i = 0; i < n; i++) yield ringStart(r) + ((off + i) % n);
  }
}
const byHash = (a, b) => (hash32(a) - hash32(b)) || (a < b ? -1 : a > b ? 1 : 0);

// names → { name: cell }. `memory` is what this browser gave each fleet before ({ name: cell });
// a remembered fleet keeps its cell, and only then is anyone new placed.
export function place(names, memory = {}) {
  const order = [...new Set(names)].sort(byHash);
  const taken = new Set(), out = {};
  for (const n of order) {
    const c = memory[n];
    if (Number.isInteger(c) && c >= 0 && !taken.has(c)) { out[n] = c; taken.add(c); }
  }
  for (const n of order) {
    if (n in out) continue;
    for (const c of wants(n)) if (!taken.has(c)) { out[n] = c; taken.add(c); break; }
  }
  return out;
}

// Where a fleet's middle sits: its cell's middle, moved by its own small offset.
export function anchorOf(name, cell, tall = false) {
  const [x, y] = cellCenter(cell, tall);
  const jx = (hash32(`${name}~x`) % (2 * JX + 1)) - JX, jy = (hash32(`${name}~y`) % (2 * JY + 1)) - JY;
  return [Math.round(x + jx), Math.round(y + jy)];
}

// A FLEET SAILS TOGETHER: the lead in front (the boats face right, so in front is to the right),
// the others behind it in columns, every other column half a row lower, the way a fleet under way
// spreads out. The order is the order the boats are listed in everywhere else (order.js: the
// lead, then as they came), so a boat keeps its place in its fleet while what it is doing changes.
//   EVERY BOAT HAS A CELL OF ITS OWN, and nothing of it leaves the cell at any zoom its name is
// drawn at. The formation this replaced squeezed its spacing to fit a cell of the plane, so a
// fleet of 36 sessions put its boats 12 world pixels apart: zoomed in, the boats sat on each
// other, every name ran under the next boat and the sleeping boats' z sat on the names. Now the
// cell is sized from the fleet's widest name and its boat, and a fleet too big for its place on
// the plane takes more room (spread, below) instead of squeezing.
//   A cell, from the top: the room a sleeping boat's z rises into (ui.css .fship-z, 14 px over the
// hull) and a waiting boat's flare; the boat, with the wake a working boat trails behind it; its
// name (sea.css .fboat-name, 11 px mono). The name is counter-scaled, so it is the one thing whose
// size in the world changes with the zoom: it is as wide as its cell at most (its max-width is the
// cell's, at the camera's scale), and it is drawn only from NAME_S up, the scale its height was
// measured at. Below that the names hide, and a boat's own shows while it is hovered or focused.
export const LEAD = { w: 64, h: 38 };
export const BOAT = { w: 32, h: 19 };
export const NAME_S = 0.7;                  // a boat's name is drawn from this scale up
export const NAME_MAX = 18;                 // characters a cell holds whole; a longer name ends in an ellipsis
const CH = 6.6;                             // one character of 11 px mono, in world pixels at scale 1
const Z_UP = 15;                            // the z's rise over the hull, and the flare's
const NAME_DY = 7;                          // from the hull's foot to its name (sea.css: top: calc(100% - 3px))
const NAME_H = Math.ceil(11 * 1.3 / NAME_S); // the name's line at the smallest scale it is drawn at
const WAKE = 0.5;                           // the wake trails half a boat behind it (sea.css .fship-wake)
const GAP_X = 14, GAP_Y = 4;                // between two cells
// A cell's box around its boat's middle, for a boat of size `b` whose names are `nw` wide.
const cellOf = (b, nw) => {
  const w = Math.max(b.w * (1 + 2 * WAKE), nw);
  return { x: -w / 2, y: -b.h / 2 - Z_UP, w, h: b.h + Z_UP + NAME_DY + NAME_H };
};
// The fleet's shape: wider than tall on a wide sea, taller than wide on an upright one, so a fleet
// fitted to the screen is as big on it as it can be.
const ASPECT = { wide: 1.6, tall: 0.55 };

// count: the boats; hasLead: the first is the lead; chars: the longest name among the others;
// tall: the sea is upright. Returns the boats' middles relative to the fleet's, the formation's
// box (z, wakes and names included), `nw`, the width a name may take in the world, and `cells`,
// each boat's cell, which is what the suite asks never to overlap.
export function formation(count, hasLead, { chars = 0, tall = false } = {}) {
  const n = Math.max(0, count - (hasLead ? 1 : 0));
  if (!count) return { spots: [], box: { x: -20, y: -12, w: 40, h: 24 }, nw: 0, cells: [] };
  const nw = Math.ceil(Math.min(NAME_MAX, Math.max(4, chars)) * CH) + 2;
  const cell = cellOf(BOAT, nw), lead = cellOf(LEAD, Math.ceil(6 * CH));
  const px = cell.w + GAP_X, py = cell.h + GAP_Y;
  const leadW = hasLead ? lead.w + GAP_X : 0;
  // How many to a column: the count whose formation is nearest the sea's shape.
  const want = tall ? ASPECT.tall : ASPECT.wide;
  let per = 1, best = Infinity;
  for (let k = 1; k <= Math.max(1, n); k++) {
    const cols = Math.ceil(n / k), w = leadW + cols * px, h = Math.max(hasLead ? lead.h : 0, (Math.min(k, n) + (cols > 1 ? 0.5 : 0)) * py);
    const d = Math.abs(Math.log(w / h / want));
    if (d < best - 1e-9) { best = d; per = k; }
  }
  const spots = [];
  if (hasLead) spots.push({ x: 0, y: 0, lead: true });
  for (let i = 0; i < n; i++) {
    const c = Math.floor(i / per), row = i % per, inCol = Math.min(per, n - c * per);
    const x = -(hasLead ? lead.w / 2 + GAP_X : 0) - px / 2 + GAP_X / 2 - c * px;
    const y = (row - (inCol - 1) / 2) * py + (c % 2 ? py / 2 : 0);
    spots.push({ x, y, lead: false });
  }
  // centre the whole formation on the fleet's middle
  const boxes = spots.map(s => { const k = s.lead ? lead : cell; return { x: s.x + k.x, y: s.y + k.y, w: k.w, h: k.h }; });
  const x0 = Math.min(...boxes.map(b => b.x)), x1 = Math.max(...boxes.map(b => b.x + b.w));
  const y0 = Math.min(...boxes.map(b => b.y)), y1 = Math.max(...boxes.map(b => b.y + b.h));
  const dx = Math.round(-(x0 + x1) / 2), dy = Math.round(-(y0 + y1) / 2);
  for (const s of spots) { s.x = Math.round(s.x + dx); s.y = Math.round(s.y + dy); }
  const cells = spots.map(s => { const k = s.lead ? lead : cell; return { x: s.x + k.x, y: s.y + k.y, w: k.w, h: k.h }; });
  return { spots, box: { x: Math.round(x0 + dx), y: Math.round(y0 + dy), w: Math.round(x1 - x0), h: Math.round(y1 - y0) }, nw, cells };
}

// A BIG FLEET TAKES THE ROOM IT NEEDS. The plane's cells are as big as a fleet of a few boats
// needs, and a fleet that outgrows its cell would lie across its neighbours. So the plane is read
// in lanes (its rows on a wide sea, its columns on an upright one) and pushed apart where, and
// only where, something would touch: a lane moves away from the middle by as much as the lane
// nearer the middle needs, and inside a lane a fleet moves along it by as much as the fleet
// before it needs. A sea of small fleets is not moved at all; a fleet that grows past its cell
// moves the fleets beyond it outward, and none nearer the middle. The push is read from the sizes
// alone, sorted, so every device that draws the same fleets draws them in the same places.
//   fleets: [{ cell, x, y, box }] with `box` relative to (x, y) → [[x, y]], in the same order.
//   `top` is room kept over each fleet for its flag; `gap` the water between two fleets.
export function spread(fleets, tall = false, { gap = 48, top = 44 } = {}) {
  const P = fleets.map((f) => {
    const lane = cellAxial(f.cell)[1];
    const b = { x0: f.box.x, x1: f.box.x + f.box.w, y0: f.box.y - top, y1: f.box.y + f.box.h };
    return tall ? { lane, a: f.y, c: f.x, a0: b.y0, a1: b.y1, c0: b.x0, c1: b.x1, da: 0, dc: 0 }
                : { lane, a: f.x, c: f.y, a0: b.x0, a1: b.x1, c0: b.y0, c1: b.y1, da: 0, dc: 0 };
  });
  const lanes = [...new Set(P.map(p => p.lane))].sort((a, b) => a - b);
  if (!lanes.length) return [];
  const ext = new Map(lanes.map((l) => {
    const ps = P.filter(p => p.lane === l);
    return [l, [Math.min(...ps.map(p => p.c + p.c0)), Math.max(...ps.map(p => p.c + p.c1))]];
  }));
  // across the lanes, outward from the one nearest the middle
  const shift = new Map();
  const mid = lanes.indexOf(lanes.reduce((m, l) => (Math.abs(l) < Math.abs(m) ? l : m), lanes[0]));
  shift.set(lanes[mid], 0);
  for (let i = mid + 1; i < lanes.length; i++) {
    const p = lanes[i - 1], l = lanes[i], sp = shift.get(p);
    shift.set(l, Math.max(sp, ext.get(p)[1] + sp + gap - ext.get(l)[0]));
  }
  for (let i = mid - 1; i >= 0; i--) {
    const p = lanes[i + 1], l = lanes[i], sp = shift.get(p);
    shift.set(l, Math.min(sp, ext.get(p)[0] + sp - gap - ext.get(l)[1]));
  }
  // along each lane, outward from the fleet nearest the middle
  for (const l of lanes) {
    const ps = P.filter(p => p.lane === l).sort((a, b) => a.a - b.a);
    for (const p of ps) p.dc = shift.get(l);
    let m = 0;
    for (let i = 1; i < ps.length; i++) if (Math.abs(ps[i].a) < Math.abs(ps[m].a)) m = i;
    for (let i = m + 1; i < ps.length; i++) { const q = ps[i - 1]; ps[i].da = Math.max(q.da, q.a + q.a1 + q.da + gap - (ps[i].a + ps[i].a0)); }
    for (let i = m - 1; i >= 0; i--) { const q = ps[i + 1]; ps[i].da = Math.min(q.da, q.a + q.a0 + q.da - gap - (ps[i].a + ps[i].a1)); }
  }
  return P.map(p => (tall ? [Math.round(p.c + p.dc), Math.round(p.a + p.da)] : [Math.round(p.a + p.da), Math.round(p.c + p.dc)]));
}

// SEARCH IGNORES CASE AND ACCENTS, and matches anywhere in a name: "senal" finds "Señal", "API"
// finds "acme-api". NFD splits a letter from its accent, and the accents are then dropped.
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// fleets: [{ name, bare, machine, boats: [{ name, lead }] }] → matches, fleets before boats, each
// group in the order the fleets were given. A boat that is a lead also answers to the word the
// screen calls a lead by (`leadWord`).
export function searchSea(fleets, q, leadWord = '') {
  const k = fold(q).trim();
  if (!k) return [];
  const hit = (s) => !!s && fold(s).includes(k);
  const out = [];
  for (const f of fleets) if (hit(f.bare) || hit(f.machine)) out.push({ kind: 'fleet', fleet: f.name });
  for (const f of fleets) for (const b of f.boats) {
    if (hit(b.name) || (b.lead && hit(leadWord))) out.push({ kind: 'boat', fleet: f.name, boat: b.name });
  }
  return out;
}
