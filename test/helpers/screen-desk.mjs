#!/usr/bin/env node
// test/helpers/screen-desk.mjs — a made-up desk that MOVES: the helper's own lines (lib/screen), answered
// by small apps that keep what was typed and pressed and that take their time to answer a press.
//
// test/helpers/screen-helper-stub.mjs answers with one window that never changes, which is what most rows
// want. What waits for a window to settle, or presses several things in a row, can only be asked of one
// that is still changing when the press has returned: a page that says "Checking…" first, a list that
// filters a moment later, a button that is grey until the fields are filled, a clock.
//
// Two ways in. As a module: `new Desk({ app, now, sleep })`, with the check's own clock, so four seconds
// of waiting take none. As a program: the helper that mcp/ghost-screen.mjs starts
// (GHOSTFLEET_SCREEN_HELPER), on the real clock, for test/helpers/ghost-speed.mjs. $DESK_APP names the app,
// and $DESK_LOG, when set, gets each request and, at the end, what the app was left holding, each line with
// this process's pid.
//
// It speaks as the Windows half does, so nothing here asks this machine about itself. WHAT A REQUEST COSTS
// (COST) IS MADE UP: no real window was timed. Only the wait after a press is the helpers' own, read in
// their source: 150 ms, then 250, then 400, until something in the window changed.
import fs from 'node:fs';
import { isMain } from '../../lib/is-main.mjs';

export const COST = { hello: 5, state: 2, watch: 20, release: 5, windows: 30, focus: 20, strip: 5, page: 20, look: 150, tree: 120, resolve: 60, focused: 40 };
export const BG_WAITS = [150, 250, 400];

export const el = (id, type, name, o = {}) => ({ id, type, name, help: '', automationId: '', enabled: true, password: false, offscreen: false, ...o });
export const field = (id, name, value, o = {}) => el(id, 'Edit', name, { editable: true, value, ...o });

// ── the apps ─────────────────────────────────────────────────────────────────────────────────
// An app: { title, process, start, view(s, t), press(id, s, desk, how), typed(id, s, desk), keys(id, s, desk, keys) }.
// `view` is what its window holds now, from its state and the clock, so a clock ticks by itself. For a check
// that wants more: `picture(s, t)`, what `look` shows; `adds(id, a, s)`, what else a press's answer says; an
// element's `ways`, those it offers in the background ([] for none). A window with a `url` shows that page, and one
// that is `minimized` is opened behind the others by the next look, which says so (`restored`) that once.
//   For a check of what is read AROUND a press: an element's `depth` is where it hangs in the tree (1 when it says none), one
// that is `gone` can be found by its name and is in no tree, and no tree of an `unread` app is given. A tree is cut at the
// `max` asked for, as the helpers cut theirs.
export const APPS = {
  // Four fields and Next; the next page comes in two steps and shows a reference.
  form: {
    title: 'New client', process: 'acme-billing',
    start: { page: 1, name: '', tax: '', city: '', phone: '', note: '' },
    view: (s) => (s.page === 1 ? [el('h', 'Text', 'New client, step 1 of 2'), field('name', 'Client name', s.name), field('tax', 'Tax number', s.tax), field('city', 'City', s.city), field('phone', 'Phone', s.phone),
      ...(s.note ? [el('note', 'Text', s.note)] : []), el('back', 'Button', 'Back', { enabled: false }), el('next', 'Button', 'Next')]
      : s.page === 'wait' ? [el('h', 'Text', 'Checking the client…'), el('bar', 'ProgressBar', '')]
        : [el('h', 'Text', 'New client, step 2 of 2'), el('ref', 'Text', 'Client reference: CL-4417'), field('mail', 'Email for receipts', s.mail || ''), el('back2', 'Button', 'Back'), el('finish', 'Button', 'Finish')]),
    press(id, s, desk) {
      if (id !== 'next') return;
      if (![s.name, s.tax, s.city, s.phone].every(Boolean)) { desk.later(80, () => { s.note = 'Fill in every field'; }); return; }
      desk.later(100, () => { s.page = 'wait'; });
      desk.later(900, () => { s.page = 2; });
    },
  },
  // Forty orders, a search that filters a moment later, and Open, grey until a row is chosen.
  orders: {
    title: 'Orders', process: 'acme-orders',
    start: { find: '', shown: '', row: '', open: '' },
    rows: Array.from({ length: 40 }, (_, i) => {
      const who = ['Acme Norte', 'Acme Sur', 'Heron Supplies', 'Tern Logistics', 'Plover Foods'][i % 5];
      return { id: `r${i}`, no: `A-${1001 + i}`, name: `A-${1001 + i}, ${who}, ${(80 + i * 7.5).toFixed(2)}` };
    }),
    view(s) {
      if (s.open === 'wait') return [el('h', 'Text', 'Loading the order…'), el('bar', 'ProgressBar', '')];
      if (s.open) {
        const r = this.rows.find(x => x.id === s.open);
        return [el('h', 'Text', `Order ${r.no}`), el('who', 'Text', r.name), el('via', 'Text', `Carrier: ${['Swift Van', 'Blue Kite', 'North Rail'][Number(r.id.slice(1)) % 3]}`), el('list', 'Button', 'Back to the list')];
      }
      const q = s.shown.toLowerCase();
      return [field('find', 'Search', s.find), ...this.rows.filter(r => r.name.toLowerCase().includes(q)).map(r => el(r.id, 'ListItem', r.name, { value: s.row === r.id ? 'selected' : '' })),
        el('open', 'Button', 'Open', { enabled: !!s.row })];
    },
    typed(id, s, desk) { if (id === 'find') desk.later(300, () => { s.shown = s.find; if (s.row && !this.rows.find(r => r.id === s.row).name.toLowerCase().includes(s.find.toLowerCase())) s.row = ''; }); },
    press(id, s, desk, how) {
      const go = (row) => { desk.later(60, () => { s.open = 'wait'; }); desk.later(800, () => { s.open = row; }); };
      if (id === 'list') { s.open = ''; return; }
      if (id === 'open') { if (s.row) go(s.row); return; }
      if (how === 'select') s.row = id;
      else go(id);
    },
  },
  // Settings open over the window a moment later; Save closes them and the window says so.
  settings: {
    title: 'Toolbox', process: 'acme-toolbox',
    start: { sheet: false, totals: false, every: 'Daily', was: null, note: '' },
    view: (s) => (s.sheet ? [el('h', 'Text', 'Settings'), el('sound', 'CheckBox', 'Play a sound', { value: 'on' }), el('totals', 'CheckBox', 'Show totals', { value: s.totals ? 'on' : 'off' }),
      ...['Daily', 'Weekly', 'Monthly'].map(n => el(n, 'RadioButton', n, { value: s.every === n ? 'selected' : '' })), el('cancel', 'Button', 'Cancel'), el('save', 'Button', s.sheet === 'saving' ? 'Saving…' : 'Save', { enabled: s.sheet !== 'saving' })]
      : [el('h', 'Text', 'Toolbox'), el('new', 'Button', 'New report'), el('set', 'Button', 'Settings'), el('note', 'Text', s.note || 'Nothing to report')]),
    press(id, s, desk) {
      if (id === 'set') desk.later(350, () => { s.sheet = true; s.was = { totals: s.totals, every: s.every }; });
      if (id === 'totals') s.totals = !s.totals;
      if (['Daily', 'Weekly', 'Monthly'].includes(id)) s.every = id;
      if (id === 'cancel') { Object.assign(s, s.was, { sheet: false }); }
      if (id === 'save') { desk.later(50, () => { s.sheet = 'saving'; }); desk.later(700, () => { s.sheet = false; s.note = `Settings saved: ${s.every.toLowerCase()} report, totals ${s.totals ? 'on' : 'off'}`; }); }
    },
  },
};

// ── the desk ─────────────────────────────────────────────────────────────────────────────────
export class Desk {
  // apps: { name: app } to use; `wins`: [{ app, handle, state }] in place of the one window of `app`.
  constructor({ app = 'form', apps = APPS, wins = null, now = () => Date.now(), sleep = (ms) => new Promise(r => setTimeout(r, ms)), cost = COST, log = () => {} } = {}) {
    this.now = now; this.sleep = sleep; this.cost = cost; this.log = log; this.t0 = now();
    this.due = []; this.sent = []; this.running = true; this.mode = ''; this.watching = false; this.paused = false; this.typing = 0; this.fought = 0;
    this.wins = (wins || [{ app }]).map((w, i) => this.make(typeof w.app === 'string' ? apps[w.app] : w.app, { handle: 4242 + i, pid: 900 + i, ...w }));
  }
  make(app, w) { return { ...w, app, title: w.title || app.title, process: w.process || app.process, state: { ...structuredClone(app.start || {}), ...(w.state || {}) } }; }
  later(ms, fn) { this.due.push({ at: this.now() + ms, fn }); }
  // The person's one Esc, as the real helper hears it: only while the ghost has their mouse.
  esc() { if (this.watching && this.mode === 'foreground') { this.paused = true; this.mode = 'stopped'; } }
  tick() {
    for (;;) {
      const next = this.due.filter(d => d.at <= this.now()).sort((a, b) => a.at - b.at)[0];
      if (!next) return;
      this.due.splice(this.due.indexOf(next), 1);
      next.fn();
    }
  }
  info(w) { return { handle: w.handle, pid: w.pid, process: w.process, title: w.title, minimized: w.minimized === true, rect: [100, 100, 720, 520] }; }
  view(w) { return w.app.view(w.state, this.now() - this.t0).map((e, i) => ({ ...e, runtimeId: `${w.handle}.${e.id}`, rect: e.rect || [120, 120 + i * 26, 300, 24] })); }
  shot(w) { return JSON.stringify([this.wins.map(x => x.handle), w.title, w.minimized === true, this.view(w)]); }
  page(w) { return w.url ? { page: { url: w.url, title: w.title, frames: [] } } : {}; }
  find(a) { return a.handle ? this.wins.find(w => w.handle === a.handle) : a.window ? this.wins.find(w => w.title.toLowerCase().includes(String(a.window).toLowerCase())) : this.wins[0]; }
  async request(op, a = {}) {
    if (this.cost[op]) await this.sleep(this.cost[op]);
    this.tick();
    this.sent.push(op === 'bg' ? `bg:${a.route}` : op === 'watch' ? `watch:${a.mode}` : op);
    const r = await this.answer(op, a);
    this.log({ op, ...a, result: r.result, ok: r.ok });
    return r;
  }
  async answer(op, a) {
    if (op === 'hello') return { ok: true, version: 2, background: true, interactive: true };
    if (op === 'state') return { ok: true, watching: this.watching, paused: this.paused, pausedBy: this.paused ? 'escape' : '', mode: this.mode };
    if (op === 'watch') { this.watching = true; this.paused = false; this.mode = a.mode === 'foreground' ? 'foreground' : 'background'; return { ok: true, mode: this.mode }; }
    if (op === 'release') { this.watching = false; this.mode = ''; return { ok: true }; }
    if (op === 'windows') return { ok: true, windows: this.wins.map(w => this.info(w)), foreground: this.wins[0]?.handle };
    const w = this.find(a);
    if (!w) return { ok: false, error: 'no-window', text: 'no window like that is open' };
    if (op === 'focus') return { ok: true, window: this.info(w), foreground: false, restored: false };
    const restored = op === 'look' && w.minimized === true;
    if (restored) w.minimized = false;
    if (op === 'look' && w.app.picture) return { ok: true, restored, png: Buffer.from(String(w.app.picture(w.state, this.now() - this.t0))).toString('base64'), width: 8, height: 6, origin: [0, 0], scale: 1, window: this.info(w), ...this.page(w) };
    if (op === 'look') return { ok: false, error: 'no-picture', text: 'this window has no picture: read it with tree' };
    if (op === 'tree') {
      if (w.app.unread) return { ok: false, error: 'error', text: 'the window could not be read' };
      const all = [{ depth: 0, type: 'Window', name: w.title, enabled: true }, ...this.view(w).filter(e => !e.gone).map(e => ({ ...e, depth: e.depth || 1 }))], max = a.max || 300;
      return { ok: true, window: this.info(w), elements: all.slice(0, max), truncated: all.length >= max, ...this.page(w) };
    }
    if (op === 'resolve') {
      const all = this.view(w), hits = all.filter(e => (a.automationId ? e.automationId === a.automationId : e.name && e.name.toLowerCase() === String(a.name || '').toLowerCase()));
      const things = hits.length > 1 ? hits.filter(e => e.type !== 'Text') : hits, e = (things.length ? things : hits)[a.index || 0];
      if (!e) return { ok: false, error: 'not-found', text: 'nothing in that window is called that' };
      if (things.length > 1 && !Number.isInteger(a.index)) return { ok: false, error: 'ambiguous', text: `${things.length} things in that window are called that`, candidates: things };
      return { ok: true, target: e, point: [e.rect[0] + 10, e.rect[1] + 10], window: this.info(w), ...this.page(w) };
    }
    if (op === 'focused') { const e = this.view(w).find(x => x.editable); return e ? { ok: true, target: e, window: this.info(w) } : { ok: false, error: 'not-found', text: 'nothing has the focus' }; }
    if (op === 'bg') return this.bg(w, a);
    if (op === 'click' || op === 'type') return this.hands(op, w, a);
    return { ok: true };
  }
  // One way in the background, then the helpers' own wait for something to change.
  async bg(w, a) {
    if (this.paused) return { ok: false, error: 'paused', text: 'the person pressed Esc' };
    const e = this.view(w).find(x => x.runtimeId === a.expect);
    if (!e) return { ok: false, error: 'gone', text: 'it is no longer there: look again' };
    if (!e.enabled) return { ok: true, result: 'none', why: 'it is disabled' };
    const ways = e.ways || { Button: ['invoke'], CheckBox: ['toggle'], RadioButton: ['select'], ListItem: ['select', 'invoke'], Edit: ['settext', 'value', 'keys'] }[e.type] || [];
    if (!ways.includes(a.route)) return { ok: true, result: 'none', why: 'not offered' };
    const was = this.shot(w);
    this.deliver(w, e, a);
    for (const ms of BG_WAITS) { await this.sleep(ms); this.tick(); if (this.shot(w) !== was) return { ok: true, result: 'done', ...(w.app.adds?.(e.id, a, w.state) || {}) }; }
    return { ok: true, result: 'unclear' };
  }
  deliver(w, e, a) {
    const s = w.state;
    if (typeof a.text === 'string') { s[e.id] = `${a.replace ? '' : s[e.id] || ''}${a.text}`; w.app.typed?.(e.id, s, this); }
    else if (Array.isArray(a.keys)) w.app.keys?.(e.id, s, this, a.keys);
    else w.app.press?.(e.id, s, this, a.route);
  }
  // The person's own mouse and keyboard, only after `watch` foreground. `typing`: they are at the keys.
  // `fought`: how many of the next presses they move the mouse in.
  async hands(op, w, a) {
    if (this.paused) return { ok: false, error: 'paused', text: 'the person pressed Esc' };
    if (this.mode !== 'foreground') return { ok: false, error: 'not-foreground', text: 'the person\'s mouse was not taken' };
    if (op === 'type' && this.typing > 0) { this.typing--; return { ok: false, error: 'typing', sent: 0, keysSent: 0, waitMs: 1500, text: 'the person is typing' }; }
    const e = this.view(w).find(x => x.runtimeId === a.expect);
    if (!e) return { ok: false, error: 'changed', text: 'something else is there now' };
    if (op === 'type' && !a.text) this.deliver(w, e, { keys: a.keys });
    else this.deliver(w, e, op === 'type' ? { text: a.text, replace: a.replace } : { route: 'click' });
    await this.sleep(60); this.tick();
    return { ok: true, fought: this.fought > 0 ? this.fought-- && 1 : 0 };
  }
  close() { this.running = false; }
}

// ── as the helper itself ─────────────────────────────────────────────────────────────────────
if (isMain(import.meta.url)) {
  const LOG = process.env.DESK_LOG, put = (j) => { if (LOG) fs.appendFileSync(LOG, `${JSON.stringify({ pid: process.pid, ...j })}\n`); };
  const desk = new Desk({ app: process.env.DESK_APP || 'form', log: (j) => put({ at: Date.now(), ...j }) });
  const ascii = (v) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  let buf = '', line = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const s = buf.slice(0, i); buf = buf.slice(i + 1);
      let q;
      try { q = JSON.parse(s); } catch { continue; }
      line = line.then(async () => { const { op, id, ...a } = q; process.stdout.write(`${ascii({ ...(await desk.request(op, a)), id })}\n`); });
    }
  });
  process.stdin.on('end', () => line.then(() => { desk.tick(); put({ left: desk.wins.map(w => w.state) }); process.exit(0); }));
}
