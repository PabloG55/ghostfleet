// web/ui/sea.jsx — THE FIRST PAGE IS A SEA. Every project is a fleet sailing on it, every session a
// boat in the colour of what it is doing (board.jsx LOOKS, lights.js), the lead the big boat in
// front. It replaced a list of project tiles, which reflowed on every poll: a fleet that started
// working moved up, and everything under it moved down.
//
// ONLY THE CAMERA MOVES. A fleet's place on the sea is its name's (sea-layout.js) and nothing on
// the sea is laid out again while the app is open: a tap on a fleet flies the camera to it, a
// pinch or a wheel moves the camera, and the world under it stays where it was. The camera is
// one transform on one element (.sea-world), so a flight or a drag is a compositor move and never
// a layout. What must stay a readable size whatever the zoom (a fleet's flag, a boat's name) is
// drawn at the world's scale undone, `scale(var(--k))`, which is a transform too. --k is written on
// those hundred-odd elements and never on the world: a custom property is inherited, and set on the
// world it restyled every pixel of every boat (some 18 000 elements at 87 sessions) on every frame.
//
// TWO DISTANCES, ONE PAGE. From far (the whole sea) a fleet is its flag: the flag is the button,
// a tap or ⏎ on it flies the camera in, and its boats are too small to aim at, so they take no
// pointer and no Tab stop. Close up (the camera's scale past NEAR, or past a big fleet's own
// close-up when that is farther out: closeAt) the boats are big, say their names (from NAME_S
// up), take a tap (the session's chat) and a Tab stop each, and the bar under the search says
// which fleet the camera is at, with the way back to the whole sea and the project's own page.
// A screen reader reaches every boat from either distance: a boat is a link whose name says the
// session, its project and its state (shiptip.jsx), and focusing one flies the camera to it.
//   Close up is a place a back goes back from. Flying in pushes one history entry at the same
// address, so the phone's back swipe, the browser's back, Esc and the bar's "All fleets" all
// return to the whole sea, and going on to a session and back returns to the fleet it was opened
// from. A pinch out of a fleet leaves the same entry, without a flight.
//
// The search finds a project or a session as it is typed (sea-layout.js searchSea) and flies the
// camera to the one it found; several are a short list over the map. The counts beside it are the
// board's legend, now a filter: a tap lights the boats in that state and dims the others, and a
// second tap clears it. Dimming is opacity: nothing is hidden and nothing moves.
//
// A FLEET THAT NEEDS THE OWNER IS SEEN FROM ANYWHERE: an amber glow on the water around it, a
// flare on its flag and the count on the flag in amber. Amber and not red because red is a
// broken session's here (lights.js: the two never share a colour).
//
// QUIET: the waves roll and break and the boats bob, in whole pixels (steps()), on transform
// and opacity only (sea.css). Under prefers-reduced-motion nothing moves but what a tap asks
// for, and that is a cut, not a flight. Everything stops while the page is hidden.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Ship, Led } from './fleet.jsx';
import { LOOKS, lookOf } from './board.jsx';
import { leadFirst } from './order.js';
import { place, anchorOf, formation, spread, searchSea, rowH, hash32, NAME_S } from './sea-layout.js';
import { useShipTips } from './shiptip.jsx';
import { useWake } from './wake.jsx';
import { useFleet, useSlot } from './adapter.jsx';
import { splitAddr } from './ui.jsx';
import { useLayer } from './select.jsx';
import { Skeleton } from './skeleton.jsx';
import { Icon } from './icon.jsx';
import { kept, setKept } from './history.js';
import { projectTo, useKeys, moveFocus, dirOf } from './keyboard.jsx';
import { t } from './i18n.js';
import './sea.css';

const ORDER = Object.keys(LOOKS);
export const NEAR = 0.8;         // from this scale up a boat is big enough to aim at
const MIN_S = 0.1;
const FLEET_MAX = 2.6;           // the closest the camera comes: one small fleet filling the window
const FLY_MS = 420;
const SLOP = 6;                  // px a finger may drift and still be a tap
const LIST_MAX = 8;              // matches listed before "keep typing"
const HUD_H = 52;                // the bar that says which fleet the camera is at
const WATER_W = 480, WATER_H = 240; // the water's tile (sea.css .sea-water): it moves by whole tiles
const KEY_ZOOM = 1.5;            // one press of + or -
const MEMORY = 'gf.sea.at';
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mod = (a, n) => ((a % n) + n) % n;
const sessionPath = (p, s) => `/p/${encodeURIComponent(p)}/s/${encodeURIComponent(s)}`;

// The cells this browser gave the fleets, so a project added later never moves one (sea-layout.js).
//   THE MEMORY HOLDS NO NAME. Nothing of the fleet is readable before the passkey: the list is
// sealed for that (src/listcache.js), with a key the daemon hands out only after the unlock. This
// map cannot wait for that key, since the first frame after a reload is placed from it, so it is
// written in the clear and keyed by a hash of each name (64 bits, two FNVs). It says how many
// fleets have a place and where; it does not say who they are. Someone who guesses a name can
// check the guess against it, and learns that fleet's cell.
const keyOf = (n) => `${hash32(n).toString(36)}.${hash32(`${n}~k`).toString(36)}`;
const readCells = () => {
  try { const v = JSON.parse(localStorage.getItem(MEMORY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
};
// What it says about these names, by name, for place().
const recall = (kept, names) => {
  const out = {};
  for (const n of names) { const c = kept[keyOf(n)]; if (c !== undefined) out[n] = c; }
  return out;
};
// A cell given to a fleet is no one else's any more: a project that left and comes back while its
// old cell is taken is placed anew, rather than taking the cell back from the fleet sitting in it.
function remember(cells, kept) {
  const next = { ...kept };
  for (const [n, c] of Object.entries(cells)) {
    const k = keyOf(n);
    for (const m of Object.keys(next)) if (m !== k && next[m] === c) delete next[m];
    next[k] = c;
  }
  const keys = Object.keys(next);
  if (keys.length > 400) { const now = new Set(Object.keys(cells).map(keyOf)); for (const k of keys) if (!now.has(k)) delete next[k]; }
  if (JSON.stringify(next) !== JSON.stringify(kept)) { try { localStorage.setItem(MEMORY, JSON.stringify(next)); } catch { /* private mode: placed the same, from the hash */ } }
  return next;
}

// The projects as fleets on the plane: where each sits, its boats in formation, its counts.
// `machine` is said only when there is more than one machine, as the sidebar heads its groups.
//   A FLEET IS ITS NAME. A row without one has nothing to fly a flag with, so it is not on the sea:
// the flag would say a light and a count and nothing else, and nothing could find it or tell it
// from its neighbour. The machine's part goes first: "@vm" is an address with no project before it,
// and splitAddr, which wants a name before the @, would hand it back whole, as if "@vm" were one.
//   EVERY FLEET HAS ITS LEAD. A lead that was closed, or never opened on that machine, is in no
// list, and a boat is drawn for each entry in one: a project with no sessions was a bare flag
// saying 0 over empty water, beside fleets whose hibernated lead sat asleep at their head. So a fleet with no lead session is given one here, drawn as that asleep
// lead: the same ship and z, the same name, at the lead's place in the formation, and counted as
// one asleep session wherever the sea counts (its flag, the counts, a reader's words, the search,
// the fit). It is drawn and nothing more: the fleet is not changed and nothing starts until a
// tap, which starts the lead as the project page does (wake.jsx start) and then opens it.
export const LEAD = 'master';            // the lead's name in every fleet (fleet-project start)
const drawnLead = () => ({ name: LEAD, lead: true, status: 'asleep', drawn: true });
export function fleetsOf(projects, hosts, memory, waking, now = Date.now() / 1000, tall = false) {
  const list = (projects || []).filter(p => String(p?.name || '').replace(/@[^@]*$/, '').trim());
  const multi = (hosts || []).length > 1;
  const cells = place(list.map(p => p.name), memory);
  const laid = list.map((p) => {
    const listed = leadFirst(p.sessions || []);
    const sessions = listed[0]?.lead ? listed : [drawnLead(), ...listed];
    const hasLead = true;
    const chars = Math.max(0, ...sessions.filter(s => !s.lead).map(s => [...String(s.name)].length));
    const f = formation(sessions.length, hasLead, { chars, tall });
    const [x, y] = anchorOf(p.name, cells[p.name], tall);
    return { p, sessions, f, cell: cells[p.name], x, y, box: f.box };
  });
  const where = spread(laid, tall);
  const fleets = laid.map(({ p, sessions, f }, j) => {
    const [bare, addr] = splitAddr(p.name);
    const host = multi ? hosts.find(h => (h.self ? '' : h.key) === (p.host_key || '')) : null;
    const machine = multi ? (host?.label || host?.key || addr || p.host || '') : addr;
    const [x, y] = where[j];
    const boats = sessions.map((s, i) => {
      const look = lookOf(waking(p.name, s.name) ? { ...s, status: 'starting' } : s, now);
      return { s, name: s.name, lead: !!s.lead, look, big: f.spots[i].lead, x: x + f.spots[i].x, y: y + f.spots[i].y };
    });
    const n = Object.fromEntries(ORDER.map(k => [k, boats.filter(b => b.look === k).length]));
    return { name: p.name, bare, machine: machine || '', cell: cells[p.name], x, y, nw: f.nw,
             box: { x: x + f.box.x, y: y + f.box.y, w: f.box.w, h: f.box.h }, boats, n, top: ORDER.find(k => n[k]) || 'off' };
  });
  // Reading order, row by row from the top: Tab, the arrows and a screen reader meet the fleets
  // as the eye does, and the order never depends on what they are doing.
  const row = rowH(tall);
  fleets.sort((a, b) => (Math.round(a.y / row) - Math.round(b.y / row)) || (a.x - b.x));
  return { fleets, cells };
}

// A flag's width on screen, from its words (sea.css .sea-flag: 12.5px mono, its padding, the
// count beside the name), capped as the flag is.
const flagWidth = (f) => Math.min(260, 40 + 7.6 * (f.bare.length + (f.machine ? f.machine.length + 3 : 0))
  + 7.4 * String(f.n.need || f.boats.length).length);

const union = (boxes) => {
  if (!boxes.length) return { x: -100, y: -60, w: 200, h: 120 };
  const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y));
  const x1 = Math.max(...boxes.map(b => b.x + b.w)), y1 = Math.max(...boxes.map(b => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

export function Sea({ projects, hosts }) {
  const fleet = useFleet();
  const wk = useWake();
  const tips = useShipTips();
  const ownerBadge = useSlot('ownerBadge');
  const listId = useId();
  const [q, setQ] = useState('');
  const [look, setLook] = useState(null);        // the state a chip lit, or none
  const [at, setAt] = useState(null);            // the fleet the camera is close to, or none
  const [near, setNear] = useState(false);
  const [found, setFound] = useState(null);      // the boat a search picked: "project/session"
  const [listOpen, setListOpen] = useState(false);
  const sea = useRef(null), stage = useRef(null), world = useRef(null), water = useRef(null), bar = useRef(null), box = useRef(null), list = useRef(null), input = useRef(null);
  const mem = useRef(null);
  if (!mem.current) mem.current = readCells();
  const cam = useRef({ s: 1, x: 0, y: 0, user: false, ready: false });
  const view = useRef({ w: 0, h: 0, top: 0 });
  const tags = useRef([]);                       // the flags and names, which take --k and --s
  const drift = useRef(null);                    // where the camera first stood, the water's zero
  const raf = useRef(0);
  const nearRef = useRef(false);
  const namedRef = useRef(null);
  const ignorePop = useRef(0);
  const chips = useRef(null);

  // THE COUNTS' ROW FADES WHERE IT RUNS ON (sea.css .sea-chips[data-fade]). A phone's line holds
  // three counts at most and scrolls sideways for the rest, and a count cut square by the row's
  // edge read as a broken word ("Just fin"); faded, it reads as more this way. Which ends run on
  // changes with a scroll, with the row's width (the proposals' button takes the end of it) and
  // with what the counts say, so all three re-mark it. The attribute is no prop, so a render
  // leaves it alone.
  useLayoutEffect(() => {
    const row = chips.current;
    if (!row) return;
    const mark = () => {
      const more = row.scrollLeft + row.clientWidth < row.scrollWidth - 1, back = row.scrollLeft > 1;
      const v = more && back ? 'both' : more ? 'right' : back ? 'left' : '';
      if ((row.getAttribute('data-fade') || '') !== v) { if (v) row.setAttribute('data-fade', v); else row.removeAttribute('data-fade'); }
    };
    mark();
    row.addEventListener('scroll', mark, { passive: true });
    const ro = new ResizeObserver(mark); ro.observe(row);
    const mo = new MutationObserver(mark); mo.observe(row, { childList: true, subtree: true, characterData: true });
    return () => { row.removeEventListener('scroll', mark); ro.disconnect(); mo.disconnect(); };
  }, []);
  // The search framed several fleets: the camera is neither on the whole sea nor at one fleet, and
  // no entry stands for it. Clearing the search, or Esc, takes it back to the whole sea; without
  // this, the camera stayed on the matches after the words that put it there had gone.
  const framed = useRef(false);
  // Upright or wide (sea-layout.js cellCenter): read from the sea's own size each time it is
  // measured. Turning the screen turns the sea and re-fits the camera on the next frame drawn.
  const [tall, setTall] = useState(() => typeof innerWidth === 'number' && innerHeight > innerWidth);
  const refit = useRef(false);

  const loaded = projects != null;
  const { fleets, cells } = fleetsOf(projects, hosts, recall(mem.current, (projects || []).map(p => p.name)), wk.waking, undefined, tall);
  useEffect(() => { if (loaded) mem.current = remember(cells, mem.current); }, [loaded, Object.entries(cells).join('|')]);
  const byName = new Map(fleets.map(f => [f.name, f]));
  const results = searchSea(fleets, q, t('common.lead'));
  const hits = q.trim() ? new Set(results.map(r => (r.kind === 'fleet' ? r.fleet : `${r.fleet}/${r.boat}`))) : null;
  const total = Object.fromEntries(ORDER.map(k => [k, fleets.reduce((a, f) => a + f.n[k], 0)]));

  // What the gestures, the keys and the history read: the render's values, not a stale closure's.
  const live = useRef({});
  live.current = { fleets, byName, at, results, q, tall };

  // ── the camera ───────────────────────────────────────────────────────────────────────────────
  // screen = world × s + (x, y), in the stage's own pixels.
  // Read from the sea itself, which the stage fills: it is there under the skeleton too, measured
  // while the page is small, so the first frame of the sea is not laid out twice to be fitted.
  const measure = () => {
    const st = sea.current;
    if (!st) return;
    const r = st.getBoundingClientRect(), b = bar.current?.getBoundingClientRect();
    view.current = { w: r.width, h: r.height, top: b ? Math.max(0, b.bottom - r.top) : 0 };
    const up = r.height > r.width;
    if (r.width && up !== live.current.tall) { refit.current = true; setTall(up); }
  };
  const apply = (c) => {
    const k = cam.current, zoomed = c.s !== k.s;
    k.s = c.s; k.x = c.x; k.y = c.y;
    const w = world.current;
    if (w) w.style.transform = `translate(${c.x}px, ${c.y}px) scale(${c.s})`;
    // A name's room is its cell's at this zoom (its max-width, sea.css), so while the camera zooms
    // with the names drawn they follow it: written once the camera stopped, a name zoomed out under
    // its old width ran under the next boat until then. A pan changes no width and writes none.
    const inv = String(1 / c.s), sc = String(c.s), names = zoomed && c.s >= NAME_S;
    for (const el of tags.current) { el.style.setProperty('--k', inv); if (names) el.style.setProperty('--s', sc); }
    // The water moves with the world under a pan, pixel for pixel: the boats sit in it, and a sea
    // that slid under them read as boats skating over a picture. Counted from where the camera
    // first stood, so placing it is no move: the water was drawn under the skeleton, and a first
    // frame that shifted it read as the page jumping. Its tile is WATER_W × WATER_H (sea.css).
    if (!drift.current) drift.current = { x: c.x, y: c.y };
    const dx = c.x - drift.current.x, dy = c.y - drift.current.y;
    if (water.current) water.current.style.transform = `translate3d(${mod(dx, WATER_W) - WATER_W}px, ${mod(dy, WATER_H) - WATER_H}px, 0)`;
    const f = nearest(c), isNear = !!f && c.s >= closeAt(f);
    if (isNear !== nearRef.current) { nearRef.current = isNear; setNear(isNear); }
    const named = c.s >= NAME_S;
    if (named !== namedRef.current) { namedRef.current = named; sea.current?.toggleAttribute('data-names', named); }
  };
  const fit = (b, { top = 0, min = MIN_S, max = 1.1 } = {}) => {
    const v = view.current, padX = 16, flag = 48, padB = 30;
    const aw = Math.max(60, v.w - 2 * padX), ah = Math.max(60, v.h - top - flag - padB);
    const s = clamp(Math.min(aw / b.w, ah / b.h), min, max);
    return { s, x: Math.round(padX + (aw - b.w * s) / 2 - b.x * s), y: Math.round(top + flag + (ah - b.h * s) / 2 - b.y * s) };
  };
  // FLEETS FITTED WITH THEIR FLAGS. A flag keeps its size on screen whatever the zoom, so from far
  // it is wider than its fleet, and a fleet with no boat is a flag on a box of nothing. The zoom
  // used to be settled in four rounds from the boxes alone, with each flag's width guessed from its
  // words: the rounds come down on the answer from above and stopped short of it, so the camera
  // was a little too close, and the outermost flag sat inside the margin or past the edge. The
  // more of the width the flags are, the slower the rounds converge, and a boatless fleet with a
  // long name on a paired machine is nearly all flag.
  //   Now the fit is exact. What the fleets take on screen grows with the zoom (each box scales,
  // each flag does not), so the widest zoom at which they fit is found by halving, and each flag's
  // size is the flag's own, read once it is drawn (the layout effect below).
  const flagSz = useRef(new Map());
  const sizeOf = (f) => flagSz.current.get(f.name) || { w: flagWidth(f), h: 28 + (f.n.need ? 16 : 0) };
  // What the fleets take on screen at scale s, the camera at 0,0: every box, and every flag, whose
  // foot is 7 px over its anchor, 6 world px over the box (sea.css .sea-flag).
  const extent = (fs, s) => {
    let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    for (const f of fs) {
      const { w, h } = sizeOf(f), cx = (f.box.x + f.box.w / 2) * s;
      l = Math.min(l, f.box.x * s, cx - w / 2); r = Math.max(r, (f.box.x + f.box.w) * s, cx + w / 2);
      t = Math.min(t, f.box.y * s, (f.box.y - 6) * s - 7 - h); b = Math.max(b, (f.box.y + f.box.h) * s);
    }
    return { l, r, t, b };
  };
  const MARGIN = 16, FOOT = 30;
  const fitFleets = (fs, opts = {}) => {
    if (!fs.length) return fit(union([]), opts);
    const { top = 0, min = MIN_S, max = 1.1 } = opts, v = view.current;
    const aw = Math.max(60, v.w - 2 * MARGIN), ah = Math.max(60, v.h - top - MARGIN - FOOT);
    const fits = (s) => { const e = extent(fs, s); return e.r - e.l <= aw && e.b - e.t <= ah; };
    let s = max;
    if (!fits(max)) {
      let lo = min, hi = max;
      if (fits(lo)) for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
      s = lo;
    }
    const e = extent(fs, s);
    return { s, x: Math.round(MARGIN + (aw - (e.r - e.l)) / 2 - e.l), y: Math.round(top + MARGIN + (ah - (e.b - e.t)) / 2 - e.t) };
  };
  // The whole sea is always the far view: fitted below NEAR, however few fleets there are.
  const fitAll = () => fitFleets(live.current.fleets, { top: view.current.top, max: NEAR * 0.95 });
  // Close up: the fleet (its box holds the names under its boats) and its flag above it, under the
  // fleet's bar. A fleet too big to be seen whole at NEAR is fitted farther out: the whole fleet
  // in view beats its names, which hide below NAME_S and show on the boat a pointer or the focus
  // is on (sea-layout.js formation).
  const fitFleet = (f) => fit({ x: f.box.x - 10, y: f.box.y - 4, w: f.box.w + 20, h: f.box.h + 8 }, { top: view.current.top + HUD_H, min: MIN_S, max: FLEET_MAX });
  // THE ZOOM'S LIMITS, and when the camera is close to a fleet, read from the fleets and the view
  // and kept until either changes: a gesture reads them on every event.
  //   lo   the whole sea fitted: no farther out than seeing everything
  //   close(f)  from this scale the camera is at f: NEAR, or as far out as f's own close-up when
  //        that is farther, so a fleet fitted below NEAR is still close up and not thrown out of
  //        it; never so far out that the whole sea would count as close to one fleet.
  const lim = useRef({});
  const limits = () => {
    const v = view.current, fs = live.current.fleets, L = lim.current;
    if (L.fs !== fs || L.w !== v.w || L.h !== v.h || L.top !== v.top) {
      Object.assign(L, { fs, w: v.w, h: v.h, top: v.top, close: new Map(), lo: fs.length && v.w ? fitAll().s : MIN_S });
    }
    return L;
  };
  const closeAt = (f) => {
    const L = limits();
    let c = L.close.get(f.name);
    if (c === undefined) { c = Math.min(NEAR, Math.max(L.lo * 1.15, fitFleet(f).s * 0.85)); L.close.set(f.name, c); }
    return c;
  };
  // The fleet under the middle of the view, or the nearest to it: inside a fleet's box first, so a
  // big fleet's edge is still that fleet and not the small one whose middle is nearer.
  const nearest = (c) => {
    const v = view.current, cx = (v.w / 2 - c.x) / c.s, cy = (v.h / 2 - c.y) / c.s;
    let best = null, bo = Infinity, bd = Infinity;
    for (const f of live.current.fleets) {
      const b = f.box, o = Math.hypot(Math.max(b.x - cx, 0, cx - b.x - b.w), Math.max(b.y - cy, 0, cy - b.y - b.h));
      const d = Math.hypot(f.x - cx, f.y - cy);
      if (o < bo || (o === bo && d < bd)) { best = f; bo = o; bd = d; }
    }
    return best;
  };
  // A zoom around a point of the stage, inside the limits; from outside them it may only come back.
  const zoomAround = (c, s, p) => {
    const L = limits(), to = clamp(s, Math.min(L.lo, c.s), Math.max(FLEET_MAX, c.s));
    const wx = (p.x - c.x) / c.s, wy = (p.y - c.y) / c.s;
    return bound({ s: to, x: p.x - wx * to, y: p.y - wy * to });
  };
  const fitSome = (names) => {
    const fs = names.map(n => live.current.byName.get(n)).filter(Boolean);
    return fs.length === 1 ? fitFleet(fs[0]) : fitFleets(fs, { top: view.current.top, max: NEAR * 0.95 });
  };
  // The middle of the view must stay over the fleets: a drag cannot lose the sea off screen.
  const bound = (c) => {
    const b = union(live.current.fleets.map(f => f.box)), v = view.current, m = 160;
    const cx = (v.w / 2 - c.x) / c.s, cy = (v.h / 2 - c.y) / c.s;
    const nx = clamp(cx, b.x - m, b.x + b.w + m), ny = clamp(cy, b.y - m, b.y + b.h + m);
    return nx === cx && ny === cy ? c : { s: c.s, x: v.w / 2 - nx * c.s, y: v.h / 2 - ny * c.s };
  };
  const stop = () => { cancelAnimationFrame(raf.current); raf.current = 0; };
  // A camera under way is marked `data-moving` on the sea, never with a class: the sea's class is
  // the render's (near, far, filtered), and a render during a flight (setAt as it begins) wrote it
  // whole and took a hand-added class with it, so the sea read as still while it flew.

  const fly = (to, done) => {
    stop();
    const from = { ...cam.current }, v = view.current;
    const end = () => { apply({ s: to.s, x: Math.round(to.x), y: Math.round(to.y) }); sea.current?.removeAttribute('data-moving'); settled(); done?.(); };
    if (reduced() || document.hidden || !world.current) { end(); return; }
    const c0 = [(v.w / 2 - from.x) / from.s, (v.h / 2 - from.y) / from.s], c1 = [(v.w / 2 - to.x) / to.s, (v.h / 2 - to.y) / to.s];
    const l0 = Math.log(from.s), l1 = Math.log(to.s), t0 = performance.now();
    sea.current?.setAttribute('data-moving', '');
    const step = (now) => {
      const p = Math.min(1, (now - t0) / FLY_MS), e = 1 - (1 - p) ** 3;
      const s = Math.exp(l0 + (l1 - l0) * e), cx = c0[0] + (c1[0] - c0[0]) * e, cy = c0[1] + (c1[1] - c0[1]) * e;
      apply({ s, x: v.w / 2 - cx * s, y: v.h / 2 - cy * s });
      if (p < 1) raf.current = requestAnimationFrame(step); else { raf.current = 0; end(); }
    };
    raf.current = requestAnimationFrame(step);
  };

  // ── close up, and back: one history entry at the same address ────────────────────────────────
  const entry = (name, how) => {
    try {
      const st = { ...(history.state || {}) };
      if (how === 'push') history.pushState({ ...st, sea: name }, '');
      else if (how === 'replace') { if (name) st.sea = name; else delete st.sea; history.replaceState(st, ''); }
    } catch { /* rate-limited: the camera still moves, back just leaves the page */ }
  };
  const zoomTo = (name, then) => {
    const f = live.current.byName.get(name);
    if (!f) return;
    framed.current = false;
    entry(name, history.state?.sea ? (history.state.sea === name ? null : 'replace') : 'push');
    setAt(name);
    cam.current.user = true;
    fly(fitFleet(f), then);
  };
  const leave = () => {
    if (history.state?.sea) { ignorePop.current++; history.back(); }
  };
  const toAll = ({ focusFlag = false } = {}) => {
    const was = live.current.at;
    framed.current = false;
    leave();
    setAt(null);
    cam.current.user = false;
    fly(fitAll());
    if (focusFlag && was) world.current?.querySelector(`.sea-flag[data-project="${CSS.escape(was)}"]`)?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const on = () => {
      if (ignorePop.current) { ignorePop.current--; return; }
      const name = history.state?.sea || null;
      const f = name && live.current.byName.get(name);
      if (f) { setAt(name); fly(fitFleet(f)); } else { setAt(null); cam.current.user = false; fly(fitAll()); }
    };
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);

  // A camera that has stopped: kept for this entry (a session opened from here comes back to the
  // same view), and the fleet it is close to named, with the entry that close up is.
  const settled = () => {
    const c = cam.current, v = view.current;
    // The names' room follows the zoom, set once the camera has stopped: a width is layout, and
    // nothing is laid out while the camera moves.
    for (const el of tags.current) el.style.setProperty('--s', String(c.s));
    setKept('sea.cam', { s: c.s, x: c.x, y: c.y, w: v.w, h: v.h, user: c.user });
    const best = nearest(c), isNear = !!best && c.s >= closeAt(best), cur = live.current.at;
    if (!isNear && cur) { leave(); setAt(null); }
    else if (isNear && best.name !== cur) { entry(best.name, cur ? 'replace' : 'push'); setAt(best.name); }
    requestAnimationFrame(declutter);
  };

  // Flags that would cover each other from far: the more urgent is drawn, the other is not, until
  // the camera comes closer (or the keyboard reaches it: :focus-visible). Not drawn at all, never
  // drawn without its name: a crowded flag used to keep its light and its count, and a sea of
  // many projects on a phone showed a row of flags saying "● 0" and nothing else.
  const declutter = () => {
    const w = world.current;
    if (!w || sea.current?.hasAttribute('data-moving')) return;
    const flags = [...w.querySelectorAll('.sea-flag')];
    for (const el of flags) el.classList.remove('crowd');     // measured whole, or a hidden name would look like room
    const items = flags.map(el => ({ el, r: el.getBoundingClientRect(), pr: Number(el.dataset.pr || 0) }))
      .sort((a, b) => b.pr - a.pr);
    const shown = [];
    for (const it of items) {
      const hit = shown.some(o => !(it.r.right + 6 < o.r.left || o.r.right + 6 < it.r.left || it.r.bottom + 2 < o.r.top || o.r.bottom + 2 < it.r.top));
      it.el.classList.toggle('crowd', hit);
      if (!hit) shown.push(it);
    }
  };

  // ── first paint, and what changes under it ─────────────────────────────────────────────────
  // Placed before the first frame is drawn, so the sea never shows a camera that is about to move.
  useLayoutEffect(() => { if (!loaded) measure(); }, [loaded]);
  useLayoutEffect(() => {
    if (!loaded || !world.current) return;
    // A poll can add a fleet or a boat: what is new takes the camera's scale before it is drawn.
    tags.current = [...world.current.querySelectorAll('.sea-flag, .fboat-name')];
    { const c = cam.current, inv = String(1 / c.s), sc = String(c.s);
      for (const el of tags.current) { el.style.setProperty('--k', inv); el.style.setProperty('--s', sc); } }
    // Every flag's size on screen, for the fit (sizeOf). Its layout size is its size on screen: it
    // is drawn at 1/s in a world at s. A flare stands 15 px over it.
    { let changed = false;
      for (const el of world.current.querySelectorAll('.sea-flag')) {
        const w = el.offsetWidth, h = el.offsetHeight + (el.querySelector('.flag-flare') ? 16 : 0), o = flagSz.current.get(el.dataset.project);
        if (w && (!o || o.w !== w || o.h !== h)) { flagSz.current.set(el.dataset.project, { w, h }); changed = true; }
      }
      if (changed) lim.current.fs = null; }
    if (!cam.current.ready) {
      if (!view.current.w) measure();
      cam.current.ready = true;
      refit.current = false;
      const k = kept('sea.cam', null), name = history.state?.sea, f = name && byName.get(name);
      const v = view.current;
      // Only a camera the person moved is put back. One they never touched is the fitted sea, and
      // fitted again it is the same, unless a fleet came in meanwhile (a paired machine's arrive
      // on a later read): put back, it framed the sea without it.
      if (k && k.user && Math.abs(k.w - v.w) < 2 && Math.abs(k.h - v.h) < 2) { cam.current.user = true; apply(k); if (f) setAt(name); }
      else if (f) { setAt(name); cam.current.user = true; apply(fitFleet(f)); }
      else apply(fitAll());
      // The names' room at the scale the sea is first drawn at. apply() writes it only for a zoom
      // with the names drawn, and settled() is not run for a camera placed before the first frame,
      // so a sea fitted below NAME_S kept the room of scale 1 until a poll's render wrote it ~3 s
      // later, and the still sea changed then with nobody touching it.
      { const sc = String(cam.current.s); for (const el of tags.current) el.style.setProperty('--s', sc); }
      requestAnimationFrame(declutter);
      return;
    }
    // The screen was turned and the sea with it (measure): every fleet moved, so the camera is put
    // back on the whole sea, or on the fleet it was at, before the turned sea is shown.
    if (refit.current) {
      refit.current = false;
      stop(); sea.current?.removeAttribute('data-moving');
      const f = live.current.at && byName.get(live.current.at);
      apply(f ? fitFleet(f) : fitAll());
      settled();
      return;
    }
    // The camera is the person's, once they have moved it: a poll never moves it. Untouched, it
    // follows a fleet that is added outside the view, so a new project is never off screen. Its
    // flag counts: asked of the boxes alone, a fleet with no boat was "in view" while its flag hung
    // half off the edge. Flown only to a camera that differs, so a sea too wide to fit at the
    // farthest zoom does not fly on every poll.
    if (!cam.current.user && !live.current.at && !raf.current && fleets.length) {
      const c = cam.current, v = view.current, e = extent(fleets, c.s);
      const out = e.l + c.x < 0 || e.t + c.y < v.top || e.r + c.x > v.w || e.b + c.y > v.h;
      const to = out && fitAll();
      if (to && (Math.abs(to.s - c.s) > 1e-3 || Math.abs(to.x - c.x) > 1 || Math.abs(to.y - c.y) > 1)) fly(to);
    }
    declutter();
  });

  // A new size (a phone turned, the desk's panel opened): the same place, fitted again.
  useEffect(() => {
    const st = stage.current;
    if (!loaded || !st || typeof ResizeObserver !== 'function') return undefined;
    let w0 = 0, h0 = 0;
    const ro = new ResizeObserver(() => {
      const r = st.getBoundingClientRect();
      if (!w0) { w0 = r.width; h0 = r.height; return; }
      if (Math.abs(r.width - w0) < 1 && Math.abs(r.height - h0) < 1) return;
      const c = cam.current, cx = (w0 / 2 - c.x) / c.s, cy = (h0 / 2 - c.y) / c.s;
      w0 = r.width; h0 = r.height;
      measure();
      if (refit.current) return;                 // turned: refitted once the turned sea is drawn
      const f = live.current.at && live.current.byName.get(live.current.at);
      if (f) apply(fitFleet(f));
      else if (!c.user) apply(fitAll());
      else apply({ s: c.s, x: r.width / 2 - cx * c.s, y: r.height / 2 - cy * c.s });
      settled();
    });
    ro.observe(st);
    return () => ro.disconnect();
  }, [loaded]);

  // The page hidden, nothing runs: not the water, not a boat (sea.css .paused).
  useEffect(() => {
    const on = () => sea.current?.classList.toggle('paused', document.hidden);
    on();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  // ── fingers, a trackpad, a wheel ───────────────────────────────────────────────────────────
  // A DRAG PANS AND A WHEEL ZOOMS. One finger or the mouse held down drags the camera; two
  // fingers pinch it. A wheel, and a trackpad's two-finger scroll, zoom around the pointer, and so
  // does a trackpad's pinch (a wheel with ctrl, as browsers send it): the sea is a map, and a
  // scroll that panned it read as the page scrolling and never reached a fleet's names. A
  // sideways scroll does nothing. Every zoom stops at the limits (zoomAround): the whole sea at
  // one end, one fleet filling the window at the other.
  // A drag ends in no click: what was under the finger when it lifted is not tapped.
  useEffect(() => {
    const el = stage.current;
    if (!loaded || !el) return undefined;
    const pts = new Map();
    let g = null, ate = false, rect = null, wheelEnd = 0;
    const local = (p) => ({ x: p.x - rect.left, y: p.y - rect.top });
    const base = () => {
      const p = [...pts.values()];
      rect = el.getBoundingClientRect();
      if (p.length === 1) g = { pinch: false, a: p[0], cam: { ...cam.current }, moved: g?.moved || false };
      else if (p.length >= 2) {
        const m = local({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
        g = { pinch: true, d0: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, m0: m, cam: { ...cam.current }, moved: true };
      }
    };
    const begin = () => { stop(); cam.current.user = true; sea.current?.setAttribute('data-moving', ''); };
    const down = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest?.('input, textarea, select')) return;
      ate = false;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      base();
      if (pts.size >= 2) { begin(); try { el.setPointerCapture(e.pointerId); } catch {} }
    };
    const move = (e) => {
      if (!pts.has(e.pointerId) || !g) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!g.pinch) {
        const p = pts.get(e.pointerId), dx = p.x - g.a.x, dy = p.y - g.a.y;
        if (!g.moved) {
          if (Math.hypot(dx, dy) < SLOP) return;
          g.moved = true; begin();
          try { el.setPointerCapture(e.pointerId); } catch {}
        }
        apply(bound({ s: g.cam.s, x: g.cam.x + dx, y: g.cam.y + dy }));
      } else {
        const [a, b] = [...pts.values()];
        const m = local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        const z = zoomAround(g.cam, g.cam.s * (Math.hypot(a.x - b.x, a.y - b.y) / g.d0), g.m0);
        apply(bound({ s: z.s, x: z.x + (m.x - g.m0.x), y: z.y + (m.y - g.m0.y) }));
      }
    };
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size) { base(); return; }
      if (g?.moved) { ate = true; sea.current?.removeAttribute('data-moving'); apply({ ...cam.current, x: Math.round(cam.current.x), y: Math.round(cam.current.y) }); settled(); }
      g = null;
    };
    const click = (e) => { if (ate) { ate = false; e.preventDefault(); e.stopPropagation(); } };
    const wheel = (e) => {
      e.preventDefault();
      if (!rect || !wheelEnd) rect = el.getBoundingClientRect();
      begin();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      // A pinch sends many small deltas, a wheel a hundred a notch: the same hand, the same zoom.
      const d = clamp(e.deltaY * unit, -240, 240) * (e.ctrlKey ? 0.01 : 0.0022);
      const c = cam.current;
      if (d) apply(zoomAround(c, c.s * Math.exp(-d), local({ x: e.clientX, y: e.clientY })));
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(() => { wheelEnd = 0; sea.current?.removeAttribute('data-moving'); apply({ ...cam.current, x: Math.round(cam.current.x), y: Math.round(cam.current.y) }); settled(); }, 160);
    };
    // Safari's trackpad pinch is a gesture event and no wheel.
    let gs = null;
    const gStart = (e) => { if (pts.size) return; e.preventDefault(); rect = el.getBoundingClientRect(); gs = { cam: { ...cam.current }, p: local({ x: e.clientX, y: e.clientY }) }; begin(); };
    const gChange = (e) => {
      if (!gs) return;
      e.preventDefault();
      apply(zoomAround(gs.cam, gs.cam.s * e.scale, gs.p));
    };
    const gEnd = () => { if (!gs) return; gs = null; sea.current?.removeAttribute('data-moving'); settled(); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('click', click, true);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', gStart);
    el.addEventListener('gesturechange', gChange);
    el.addEventListener('gestureend', gEnd);
    return () => {
      for (const [n, f] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['wheel', wheel],
        ['gesturestart', gStart], ['gesturechange', gChange], ['gestureend', gEnd]]) el.removeEventListener(n, f);
      el.removeEventListener('click', click, true);
      clearTimeout(wheelEnd);
    };
  }, [loaded]);

  // ── search ─────────────────────────────────────────────────────────────────────────────────
  // The camera follows the typing once it pauses: one match flies to it, several to all of them.
  useEffect(() => {
    if (!q.trim()) { setFound(null); if (framed.current && !live.current.at) toAll(); return undefined; }
    const id = setTimeout(() => {
      const r = live.current.results;
      if (!r.length) return;
      const names = [...new Set(r.map(x => x.fleet))];
      const one = r.length === 1 ? r[0] : null;
      setFound(one && one.kind === 'boat' ? `${one.fleet}/${one.boat}` : null);
      if (names.length === 1) zoomTo(names[0]);
      else { leave(); setAt(null); framed.current = true; fly(fitSome(names)); }
    }, 220);
    return () => clearTimeout(id);
  }, [q]);
  const pick = (r) => {
    setListOpen(false);
    setFound(r.kind === 'boat' ? `${r.fleet}/${r.boat}` : null);
    zoomTo(r.fleet, () => {
      const sel = r.kind === 'boat'
        ? `a.fboat[data-project="${CSS.escape(r.fleet)}"][data-session="${CSS.escape(r.boat)}"]`
        : `.sea-flag[data-project="${CSS.escape(r.fleet)}"]`;
      world.current?.querySelector(sel)?.focus({ preventScroll: true });
    });
  };
  const several = q.trim() && results.length !== 1;
  useLayer(listOpen && !!several, (n) => !!(list.current?.contains(n) || box.current?.contains(n)), () => setListOpen(false));

  // ── the desk's keys (keyboard.jsx) ─────────────────────────────────────────────────────────
  //   1-9            the lead of the project at that position, in the fleet's own order (the
  //                  desk's proj_nth), never the order on the sea
  //   ← → ↑ ↓ hjkl   from fleet to fleet; close up, from boat to boat. ⏎ is the one in focus's own
  //   Ctrl-s         the focused fleet's project page
  //   + -            zoom in and out around the middle of the view · 0  the whole sea
  //   /              the sea's search · Esc  back to the whole sea, then clears a lit state
  useKeys((key, e, layer) => {
    const { k, lk, ctrl } = key;
    if (ctrl) {
      if (lk !== 's') return false;
      const p = document.activeElement?.closest?.('[data-project]')?.dataset.project;
      if (p) layer.go(projectTo(p));
      return true;
    }
    if (k === 'Escape') {
      if (live.current.at) { toAll({ focusFlag: true }); return true; }
      if (framed.current) { toAll(); return true; }
      if (look) { setLook(null); return true; }
      return false;
    }
    if (key.alt) return false;
    if (k === '/') { input.current?.focus(); input.current?.select(); return true; }
    if (k === '+' || k === '=' || k === '-' || k === '_') {
      const v = view.current, c = cam.current;
      cam.current.user = true;
      fly(zoomAround(c, c.s * (k === '+' || k === '=' ? KEY_ZOOM : 1 / KEY_ZOOM), { x: v.w / 2, y: (v.top + v.h) / 2 }));
      return true;
    }
    if (k === '0') { toAll(); return true; }
    const d = dirOf(key);
    if (d) { moveFocus(nearRef.current ? '.sea-map a.fboat' : '.sea-map .sea-flag', d); return true; }
    if (/^[1-9]$/.test(k)) {
      const p = (projects || [])[Number(k) - 1];
      if (p) layer.toLead(p.name);
      return true;
    }
    return false;
  });

  // ── drawing ────────────────────────────────────────────────────────────────────────────────
  const dimBoat = (f, b) => (look && b.look !== look) || (hits && !hits.has(f.name) && !hits.has(`${f.name}/${b.name}`));
  const dimFleet = (f) => (look && !f.n[look]) || (hits && !hits.has(f.name) && !f.boats.some(b => hits.has(`${f.name}/${b.name}`)));
  const atF = at ? byName.get(at) : null;
  const words = (f) => [
    f.machine ? `${f.bare} · ${f.machine}` : f.bare,
    f.boats.length ? t('sea.boats', { n: f.boats.length }) : t('sea.noBoats'),
    f.n.need ? t('sea.needs', { n: f.n.need }) : null,
  ].filter(Boolean).join(', ');

  // A tap on an asleep boat wakes it and then opens it (wake.jsx). The lead drawn for a fleet that
  // has none (fleetsOf) is not there to wake: it is started, and opened under the name the start
  // answers with. Both are called in the tap's own turn.
  const boatEl = (f, b) => {
    const L = LOOKS[b.look];
    const asleep = b.s.status === 'asleep';
    const tap = b.s.drawn
      ? (e) => { e.preventDefault(); wk.start(f.name, b.name, (r) => fleet.go(sessionPath(f.name, r?.session || r?.lead || b.name))); }
      : asleep ? (e) => { e.preventDefault(); wk.wake(f.name, b.name, () => fleet.go(sessionPath(f.name, b.name))); } : null;
    const bound = tips.bind({ project: f.name, name: b.name, lead: b.lead, ts: b.s.ts, session: b.s, word: L.label, light: L.light }, tap);
    const badge = ownerBadge(b.s, 15);
    const w = b.big ? 64 : 32, h = b.big ? 38 : 19;
    const cls = `fboat c-${L.color} lk-${b.look}${b.big ? ' big' : ''}${dimBoat(f, b) ? ' dim' : look && b.look === look ? ' lit' : ''}${found === `${f.name}/${b.name}` ? ' found' : ''}`;
    return (
      <a key={b.name} class={cls} href={`#${sessionPath(f.name, b.name)}`} data-project={f.name} data-session={b.name}
         tabIndex={near ? 0 : -1} style={{ left: `${b.x - w / 2 - 6}px`, top: `${b.y - h / 2 - 6}px` }}
         {...bound}
         onFocus={(e) => { bound.onFocus(e); if (live.current.at !== f.name) zoomTo(f.name); }}>
        <Ship size={w} state={L.light} />
        <span class="fboat-name" aria-hidden="true">{b.lead ? t('common.lead') : b.name}</span>
        {badge ? <span class="fboat-owner">{badge}</span> : null}
      </a>
    );
  };

  const fleetEl = (f) => {
    const L = LOOKS[f.top];
    const need = f.n.need;
    const pr = need * 10000 + f.boats.length;
    const cx = f.box.x + f.box.w / 2;
    return (
      <section key={f.name} class={`sea-fleet c-${L.color} lk-${f.top}${need ? ' need' : ''}${dimFleet(f) ? ' dim' : ''}${at === f.name ? ' at' : ''}`}
               data-project={f.name} data-cell={f.cell} aria-label={f.machine ? `${f.bare} · ${f.machine}` : f.bare}
               style={{ '--nw': `${f.nw}px` }} onPointerEnter={() => tips.warm(f.name)}>
        {need ? <i class="sea-glow" aria-hidden="true" style={{ left: `${cx}px`, top: `${f.box.y + f.box.h / 2}px`, '--glow': `${Math.max(f.box.w, f.box.h) / 2 + 70}px` }} /> : null}
        <i class="sea-hull" aria-hidden="true" onClick={() => zoomTo(f.name)}
           style={{ left: `${f.box.x - 14}px`, top: `${f.box.y - 10}px`, width: `${f.box.w + 28}px`, height: `${f.box.h + 20}px` }} />
        <button type="button" class="sea-flag" data-project={f.name} data-pr={pr} aria-label={words(f)} aria-current={at === f.name ? 'location' : undefined}
                style={{ left: `${cx}px`, top: `${f.box.y - 6}px` }}
                onClick={() => zoomTo(f.name)}
                onFocus={(e) => { if (nearRef.current && live.current.at !== f.name && e.currentTarget.matches(':focus-visible')) zoomTo(f.name); }}>
          {need ? <i class="flag-flare" aria-hidden="true" /> : null}
          <span class="fleet-name">{f.bare}{f.machine ? <small class="at"> · {f.machine}</small> : null}</span>
          {/* how many need the owner, in the badge the top bar counts them in; otherwise how many boats */}
          {need ? <span class="badge need flag-need" aria-hidden="true">{need}</span>
            : <span class="flag-n" aria-hidden="true"><Led state={LOOKS[f.top].light} hidden />{f.boats.length}</span>}
        </button>
        {f.boats.map(b => boatEl(f, b))}
      </section>
    );
  };

  return (
    <>
    <section class={`sea-map${near ? ' near' : ' far'}${look ? ' filtered' : ''}`} ref={sea} aria-label={t('sea.label')}>
      <div class="sea-water" ref={water} aria-hidden="true">
        <span class="sea-surface"><span class="sea-swell"><i class="sea-trough" /><i class="sea-crest" /></span><i class="sea-caps" /><i class="sea-caps b" /></span>
      </div>
      <div class="sea-shine" aria-hidden="true"><i class="sea-deep" /><i class="sea-moon" /></div>
      <div class="sea-bar" ref={bar} role="search">
        <label class="sea-find" ref={box}>
          <Icon name="search" />
          <input ref={input} type="search" class="sea-search" value={q} placeholder={t('sea.search')} aria-label={t('sea.searchLabel')}
                 role="combobox" aria-expanded={!!(listOpen && several)} aria-controls={listId} aria-autocomplete="list"
                 enterkeyhint="search" autocomplete="off" spellcheck={false}
                 onInput={(e) => { setQ(e.currentTarget.value); setListOpen(true); }}
                 onFocus={() => setListOpen(true)}
                 onKeyDown={(e) => {
                   if (e.isComposing || e.keyCode === 229) return;
                   if (e.key === 'Escape') { e.preventDefault(); if (q) { setQ(''); setListOpen(false); } else e.currentTarget.blur(); }
                   else if (e.key === 'Enter' && results[0]) { e.preventDefault(); pick(results[0]); }
                   else if (e.key === 'ArrowDown' && several && results.length) { e.preventDefault(); setListOpen(true); requestAnimationFrame(() => list.current?.querySelector('button')?.focus()); }
                 }} />
        </label>
        <div class="sea-chips" ref={chips} role="group" aria-label={t('sea.states')}>
          {loaded ? ORDER.filter(k => total[k]).map(k => (
            <button key={k} type="button" class={`lg c-${LOOKS[k].color} lk-${k}${look === k ? ' on' : ''}`} aria-pressed={look === k}
                    aria-label={`${total[k]} ${LOOKS[k].label}`}
                    onClick={() => setLook(look === k ? null : k)}>
              <Led state={LOOKS[k].light} hidden /><b>{total[k]}</b> <small>{LOOKS[k].label}</small>
            </button>
          )) : null}
        </div>
      </div>

      {atF ? (
        <div class="sea-hud">
          <button type="button" class="btn sm sea-back" onClick={() => toAll({ focusFlag: true })}><Icon name="back" /> {t('sea.all')}</button>
          <p class="sea-hud-name"><span class="ellipsis">{atF.bare}{atF.machine ? <small class="at"> · {atF.machine}</small> : null}</span>
            <small class="muted">{atF.boats.length ? t('sea.boats', { n: atF.boats.length }) : t('sea.noBoats')}</small></p>
          <a class="btn sm sea-open" href={`#${projectTo(atF.name)}`}>{t('sea.open')}</a>
        </div>
      ) : null}

      {listOpen && several ? (
        <div class="sea-found menu" id={listId} ref={list} role="region" aria-label={t('sea.found', { n: results.length })}>
          {results.length ? (
            <ul>
              {results.slice(0, LIST_MAX).map((r) => {
                const f = byName.get(r.fleet), b = r.kind === 'boat' ? f.boats.find(x => x.name === r.boat) : null;
                return (
                  <li key={`${r.kind}:${r.fleet}/${r.boat || ''}`}>
                    <button type="button" class="sea-hit" onClick={() => pick(r)}
                            onKeyDown={(e) => {
                              const items = [...list.current.querySelectorAll('button')], i = items.indexOf(e.currentTarget);
                              if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus(); }
                              else if (e.key === 'ArrowUp') { e.preventDefault(); if (i > 0) items[i - 1].focus(); else box.current?.querySelector('input')?.focus(); }
                            }}>
                      <Led state={LOOKS[b ? b.look : f.top].light} hidden />
                      <span class="grow ellipsis">{b ? (b.lead ? t('common.lead') : b.name) : f.bare}</span>
                      <small class="muted ellipsis">{b ? (f.machine ? `${f.bare} · ${f.machine}` : f.bare) : t('sea.project')}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <p class="muted sea-none">{t('sea.none', { q: q.trim() })}</p>}
          {results.length > LIST_MAX ? <p class="muted small sea-more">{t('sea.more', { n: results.length - LIST_MAX })}</p> : null}
        </div>
      ) : null}
      {/* The sea comes after its controls in the DOM, so Tab reads as the eye does: the search, the
          states, the fleet's own bar when one is close, and then the fleets. Stacking is by z-index. */}
      {loaded ? (
        <div class="sea-stage" ref={stage}>
          <div class="sea-world" ref={world}>{fleets.map(fleetEl)}</div>
          {!fleets.length ? <p class="sea-empty muted">{t('sea.empty')} <a href="#/ghosts">{t('sea.emptyGhosts')}</a></p> : null}
        </div>
      ) : <Skeleton shape="fleets" box="sea-stage" n={3} />}
      <p class="sea-sr" role="status" aria-live="polite">{q.trim() ? t('sea.found', { n: results.length }) : ''}</p>
      {tips.card}
    </section>
    {/* A wake that failed says why in a sheet over the whole screen, so it is drawn BESIDE the sea:
        inside, the sea's paint containment makes its box the one a fixed scrim is placed in, and
        the sheet covered the sea alone, under the bar (the proposals' sheet, home.jsx). */}
    {wk.sheet}
    </>
  );
}
