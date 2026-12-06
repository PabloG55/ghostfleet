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
// the others behind it in short columns, every other column half a row lower, the way a fleet
// under way spreads out. The order is the order the boats are listed in everywhere else
// (order.js: the lead, then as they came), so a boat keeps its place in its fleet while what it
// is doing changes. A big fleet is wider; past what a cell holds its boats close up instead.
// Returns boat centres relative to the fleet's middle and the formation's box.
export const LEAD = { w: 64, h: 38 };
export const BOAT = { w: 32, h: 19 };
export function formation(count, hasLead) {
  const n = Math.max(0, count - (hasLead ? 1 : 0));
  const per = n <= 2 ? Math.max(n, 1) : n <= 9 ? 3 : n <= 20 ? 4 : 5;
  const cols = Math.ceil(n / per);
  let px = 50, py = 34;
  const leadW = hasLead ? LEAD.w + 18 : 0;
  if (cols * px + leadW > MAX_W) px = Math.max(12, (MAX_W - leadW) / cols);
  if ((per + 0.5) * py > MAX_H) py = Math.max(10, MAX_H / (per + 0.5));
  const spots = [];
  if (hasLead) spots.push({ x: 0, y: 0, lead: true });
  for (let i = 0; i < n; i++) {
    const c = Math.floor(i / per), row = i % per, inCol = Math.min(per, n - c * per);
    const x = -(hasLead ? LEAD.w / 2 + 18 : 0) - BOAT.w / 2 - c * px;
    const y = (row - (inCol - 1) / 2) * py + (c % 2 ? py / 2 : 0);
    spots.push({ x, y, lead: false });
  }
  // centre the whole formation on the fleet's middle
  const xs = spots.map(s => [s.x - (s.lead ? LEAD.w : BOAT.w) / 2, s.x + (s.lead ? LEAD.w : BOAT.w) / 2]);
  const ys = spots.map(s => [s.y - (s.lead ? LEAD.h : BOAT.h) / 2, s.y + (s.lead ? LEAD.h : BOAT.h) / 2]);
  if (!spots.length) return { spots, box: { x: -20, y: -12, w: 40, h: 24 } };
  const x0 = Math.min(...xs.map(a => a[0])), x1 = Math.max(...xs.map(a => a[1]));
  const y0 = Math.min(...ys.map(a => a[0])), y1 = Math.max(...ys.map(a => a[1]));
  const dx = -(x0 + x1) / 2, dy = -(y0 + y1) / 2;
  for (const s of spots) { s.x = Math.round(s.x + dx); s.y = Math.round(s.y + dy); }
  return { spots, box: { x: Math.round(x0 + dx), y: Math.round(y0 + dy), w: Math.round(x1 - x0), h: Math.round(y1 - y0) } };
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
