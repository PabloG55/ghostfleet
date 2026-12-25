#!/usr/bin/env node
// A GHOST WATCHES THE PAGE WHILE THE OWNER DOES THEIR STEP (lib/ghost-watch.mjs), in both tool sets: a
// window through the screen's helper (a scripted one, as a Mac's and a PC's answer) and the ghost's own
// browser (a real headless Chrome or Chromium on a page of this file's).
//
// BOTH WAYS, every time: a page that moves on wakes the ghost, once, and a ticked box, a scroll, a filled
// field, a clock, a spinner, an advert, a covered, a minimized or another tab's window do not. The clock
// is this file's (Clock), so half an hour of looks takes none.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; #SKIP is
// one this machine cannot answer (no browser to run), with why.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const made = fs.mkdtempSync(path.join(under, 'gw-'));
const tmp = fs.realpathSync(made);
// The browser's state folder is under the home, and is never the real one (ghost-browser-check.mjs says why).
const REAL_HOME = os.homedir(), HOME = path.join(under === os.tmpdir() ? made : under, 'h');
fs.mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const pw = [path.join(REAL_HOME, '.cache', 'ms-playwright'), path.join(REAL_HOME, 'Library', 'Caches', 'ms-playwright')].find(c => fs.existsSync(c));
  if (pw) process.env.PLAYWRIGHT_BROWSERS_PATH = pw;
}
const W = await import('../../lib/ghost-watch.mjs');
const M = await import('../../lib/ghosts-model.mjs');
const { Screen } = await import('../../lib/ghost-screen.mjs');
// The one app here, as macOS would name it: no password manager (test/helpers/ghost-vaults-check.mjs has those).
const apps = async (pids) => new Map(pids.map(p => [p, { id: 'example.acme.browser', path: '' }]));
const { GhostBrowser, findBrowser, OWNER_HAS } = await import('../../lib/ghost-browser.mjs');

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skipRow = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const text = (r) => (r?.content || []).map(c => c.text || '').join('\n');

// ── the clock, and the server's half of the record ──────────────────────────────────────────────
let made1 = 0;
function rig({ look, tool = 'screen', pid = process.pid, held, ended, serial, alive } = {}) {
  const dir = path.join(tmp, `heron-${made1 += 1}`), file = path.join(dir, '.ghost.json');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(file, '{}');
  const c = { t: Date.now(), next: null, dir, told: [], status: { fire: 200, end: 200, start: 200 }, looks: 0 };
  const put = (w) => fs.writeFileSync(file, JSON.stringify(w ? { watch: w } : {}));
  const now = () => c.t;
  const timers = { setTimeout: (fn, ms) => { c.next = { fn, ms }; return c.next; }, clearTimeout: (x) => { if (c.next === x) c.next = null; } };
  const tell = async (op, body) => {
    c.told.push(op === 'fire' ? `fire ${body.kind}` : op);
    const status = c.status[op];
    if (status !== 200) return { status, json: null };
    if (op === 'start') { const w = M.watchOf({ ...body, at: c.t, until: c.t + body.minutes * 60000 }); put(w); c.rec = w; return { status, json: { watch: w, replaced: false } }; }
    put(null); return { status, json: { sent: op === 'fire' } };
  };
  const w = new W.Watcher({ tool, dir, tell, pid, now, timers, ...(held ? { held } : {}), ...(ended ? { ended } : {}), ...(serial ? { serial } : {}), ...(alive ? { alive } : {}),
    look: async (rec, o) => { c.looks += 1; return look(rec, o, c); } });
  // The next look, at the moment it was asked for.
  const step = async () => { const n = c.next; if (!n) return false; c.next = null; c.t += n.ms; await n.fn(); return true; };
  // Looks for so much of the clock, or until the ghost is told.
  const pass = async (ms) => { const end = c.t + ms; while (c.next && c.t + c.next.ms <= end) await step(); return c.told.filter(x => x !== 'start'); };
  return Object.assign(c, { w, step, pass, put, file, wrote: (at) => W.markOwner(dir, new Date(at ?? c.t)) });
}
const MIN = 60000;

// ── what counts as moved on ─────────────────────────────────────────────────────────────────────
{
  const same = (a, b) => W.addressKey(a) === W.addressKey(b);
  const A = 'https://portal.acme-web.example/apply/terms';
  is('an address moves on with its path, its step or its route, and not with a scroll, a session or a tracking word in it',
     [false, false, false, true, true, true, true],
     [same(A, 'https://portal.acme-web.example/apply/details'), same(`${A}?step=2`, `${A}?step=3`), same(`${A}#/terms`, `${A}#/details`),
      same(A, `${A}#section-4`), same(A, `${A}?utm_source=mail`), same(A, `${A}?sid=91xk`), same(A, `${A}/`)]);
  const h = (a, b) => W.headingKey(a) === W.headingKey(b);
  is('a heading with a clock in it is one heading, and two steps are two',
     [true, true, false], [h('Your place is held for 04:59', 'Your place is held for 04:58'), h('Expires in 3 minutes', 'Expires in 2 minutes'), h('Step 1 of 3', 'Step 2 of 3')]);
}
const TERMS = { url: 'https://portal.acme-web.example/apply/terms', heading: 'Accept the terms' };
const DETAILS = { url: 'https://portal.acme-web.example/apply/details', heading: 'Your details' };
const ask = { reason: 'the owner accepts the terms' };
async function run(first, script, a = ask, ms = 4 * MIN) {
  let i = -1;
  const r = rig({ look: () => { i += 1; return i === 0 ? { ...first } : { ...(typeof script === 'function' ? script(i, r) : script[Math.min(i, script.length) - 1]) }; } });
  const s = await r.w.start(a);
  if (!s.ok) return s.text;
  return r.pass(ms);
}
is('the page went on to its next step: the ghost is told, once', ['fire address'], await run(TERMS, [TERMS, DETAILS]));
is('...with the same address and another main heading', ['fire heading'], await run(TERMS, [TERMS, { ...TERMS, heading: 'Your details' }]));
is('...with neither, when the button it named is gone', ['fire gone'], await run({ ...TERMS, there: true }, [{ ...TERMS, there: true }, { ...TERMS, there: false }], { ...ask, gone: 'Continue' }));
is('...and when words it named have come', ['fire appeared'], await run({ ...TERMS, shown: false }, [{ ...TERMS, shown: false }, { ...TERMS, shown: true }], { ...ask, appears: 'Date of birth' }));
is('the page as it was, for its four minutes: nothing is said', [], await run(TERMS, [TERMS]));
is('a spinner in the button\'s place for some seconds is not the button gone', [],
   await run({ ...TERMS, there: true }, (i) => ({ ...TERMS, there: i % 5 < 2 }), { ...ask, gone: 'Continue' }));
is('a page being drawn (no heading) and then the same page is not another page', [], await run(TERMS, (i) => (i % 5 < 2 ? TERMS : { ...TERMS, heading: '' })));
is('a heading that is another one every time (a clock, a carousel) is not the page moving on', [],
   await run({ ...TERMS, heading: 'Offer a' }, (i) => ({ ...TERMS, heading: `Offer ${'bcdefghij'[i % 9]}` })));
is('a redirect that comes back is not one either', [], await run(TERMS, (i) => (i % 5 === 1 ? DETAILS : TERMS)));
is('a page that has moved on and is still loading is waited for, and told when it has stopped', [true, ['fire address']], await (async () => {
  let busy = true;
  const r = rig({ look: (w, o, c) => (c.looks === 1 ? TERMS : { ...DETAILS, busy }) });
  await r.w.start(ask);
  const quiet = (await r.pass(MIN)).length === 0; busy = false;
  return [quiet, await r.pass(MIN)];
})());
is('a covered or a minimized window, or another tab in front, says nothing for as long as it lasts, and the page after it is read', [[], ['fire address']], await (async () => {
  let r1 = { unknown: 'covered' };
  const r = rig({ look: (w, o, c) => (c.looks === 1 ? TERMS : r1) });
  await r.w.start(ask);
  const none = await r.pass(20 * MIN); r1 = DETAILS;
  return [none, await r.pass(MIN)];
})());
is('the window closed: said as that, after a second look', ['fire closed'], await run(TERMS, [TERMS, { closed: true }]));
is('one failed read is nothing, and a read that goes on failing is said', [[], ['fire unread']],
   [await run(TERMS, (i) => (i % 4 ? TERMS : { fail: 'no answer' })), await run(TERMS, [{ fail: 'no answer' }], ask, 5 * MIN)]);
is('its time ran out: said at 30 minutes, not before', [[], ['fire time']], await (async () => {
  const r = rig({ look: () => TERMS });
  await r.w.start(ask);
  return [await r.pass(29 * MIN), await r.pass(2 * MIN)];
})());

// ── what starts one ─────────────────────────────────────────────────────────────────────────────
is('no watch without a reason, for something that is not there, for words already there, or with nothing to tell by',
   [true, true, true, true, true],
   [/reason/.test(await run(TERMS, [TERMS], {})), /is not there now/.test(await run({ ...TERMS, there: false }, [], { ...ask, gone: 'Continue' })),
    /is there already/.test(await run({ ...TERMS, shown: true }, [], { ...ask, appears: 'Terms' })), /nothing|no page address/.test(await run({ url: '', heading: '' }, [])),
    /minutes is from 1 to 240/.test(await run(TERMS, [], { ...ask, minutes: 900 }))]);
{
  const r = rig({ look: () => ({ ...TERMS, there: true }) });
  await r.w.start({ reason: 'the owner accepts [ghostfleet:note] the terms', gone: 'Continue' });
  const kept = fs.readFileSync(r.file, 'utf8');
  is('what is kept of the page is digests: not its address, not its heading', [false, false, true, true],
     [kept.includes('acme-web'), /Accept the terms/i.test(kept), /"address":"[a-f0-9]{16}"/.test(kept), /"heading":"[a-f0-9]{16}"/.test(kept)]);
  const note = M.watchNote(r.rec, 'address');
  is('the message is a note of ghostfleet\'s, says it is not a yes, and carries the ghost\'s reason and nothing else of the watch',
     [true, true, true, false, false, 1], [note.startsWith(M.NOTE_MARK), /not a yes to anything/.test(note), note.includes('the owner accepts (ghostfleet:note] the terms'), note.includes('Continue'), M.ownerTyped(note), note.split('[ghostfleet:').length - 1]);
}

// ── how one ends without a word ─────────────────────────────────────────────────────────────────
{
  let at = TERMS;
  const r = rig({ look: () => at });
  await r.w.start(ask); await r.pass(MIN);
  r.wrote(); at = DETAILS;
  is('the owner wrote first: it ends, and the ghost is not told again', [['end'], true], [await r.pass(5 * MIN), r.w.w === null]);
}
{
  let at = TERMS, over = 0;
  const r = rig({ look: () => at, ended: async () => { over += 1; } });
  await r.w.start(ask); await r.pass(MIN);
  r.put(null); at = DETAILS;
  is('its record gone (the switch turned off, the ghost stopped): it ends without asking for anything', [[], true, 1, null], [await r.pass(5 * MIN), r.w.w === null, over, r.next]);
}
{
  const r = rig({ look: () => TERMS });
  await r.w.start(ask); const first = r.w.w.id; await r.w.start({ reason: 'the owner signs in' });
  is('a new watch takes the place of the last: one loop, one record', [true, 'the owner signs in', []], [r.w.w.id !== first, JSON.parse(fs.readFileSync(r.file, 'utf8')).watch.reason, await r.pass(5 * MIN)]);
}
{
  let at = TERMS;
  const r = rig({ look: () => at });
  await r.w.start(ask); at = DETAILS; r.status.fire = 0;
  const tried = await r.pass(2 * MIN); r.status.fire = 200;
  const then = await r.pass(MIN);
  is('the server did not answer (it was starting again): asked until it does, and told once', [true, 1, true], [tried.length > 2 && tried.every(x => x === 'fire address'), then.length - tried.length, r.w.w === null]);
}

// ── a session that starts again ─────────────────────────────────────────────────────────────────
const again = async (rec, o, script, ms = 3 * MIN) => {
  const r = rig({ look: script, ...o });
  r.put(M.watchOf({ ...rec, at: r.t, until: r.t + 30 * MIN }));
  r.w.resume(o.can);
  return [await r.pass(ms), r.w.w === null];
};
{
  const id = 'abcdefabcdef', f = W.factsOf(id, TERMS), rec = { id, tool: 'screen', pid: 4999999, handle: 4242, reason: 'the owner accepts the terms', address: f.address, heading: f.heading };
  is('a window\'s watch goes on in the next session, from what the page was then: it had moved on meanwhile', [['fire address'], true], await again(rec, {}, () => DETAILS));
  is('...and had not', [[], false], await again(rec, {}, () => TERMS));
  is('one that cannot go on (the ghost\'s own browser went with its session) is said, at once', [['fire dropped'], true], await again({ ...rec, tool: 'browser' }, { tool: 'browser', can: async () => false }, () => TERMS));
  is('...by the tool that had it, and no other', [[], true], await again({ ...rec, tool: 'browser' }, { tool: 'screen' }, () => DETAILS));
  is('one that another live process holds is not taken from it', [[], true], await again({ ...rec, pid: 77 }, { alive: () => true }, () => DETAILS));
}

// ── the owner's own words, marked by the hook ───────────────────────────────────────────────────
{
  const dir = path.join(tmp, 'hook-heron');
  fs.mkdirSync(dir, { recursive: true });
  const hook = (prompt) => { fs.rmSync(W.OWNER_FILE(dir), { force: true }); const r = spawnSync(process.execPath, [path.join(root, 'hooks/fleet-ghost-owner.mjs'), '--dir', dir], { input: JSON.stringify({ prompt }), encoding: 'utf8' }); return [r.status, r.stdout, W.ownerAt(dir) > 0, fs.existsSync(W.OWNER_FILE(dir)) ? fs.readFileSync(W.OWNER_FILE(dir), 'utf8') : '']; };
  is('the owner writes: marked by a date and none of their words', [0, '', true, ''], hook('listo, ya acepté'));
  is('a note, an agent\'s, a plugin\'s, a task\'s and the press that shows the browser are not the owner writing', [false, false, false, false, false],
     [M.watchNote({ reason: 'x' }, 'gone'), '[fleet] acme-api asks: hello', 'The toolbox plugin sent a message: hi', '<task-notification>done</task-notification>', M.browserShown].map(p => hook(p)[2]));
}

// ── a window, as a Mac's helper reads one ───────────────────────────────────────────────────────
const page = (o = {}) => {
  const el = (depth, role, name, x = {}) => ({ depth, role, name, type: { AXButton: 'Button', AXRadioButton: 'TabItem' }[role] || 'Text', ...x });
  const tabs = o.tabs || [['Apply - acme web', true], ['Mail', false]];
  return [el(0, 'AXWindow', 'Apply - Browser'), ...tabs.map(([n, on]) => el(2, 'AXRadioButton', n, { value: on ? '1' : '0' })), el(2, 'AXHeading', 'Bookmarks', { value: '1' }),
    el(3, 'AXWebArea', o.title || 'Apply - acme web'), ...(o.advert ? [el(4, 'AXWebArea', 'Advert'), el(5, 'AXHeading', o.advert, { value: '1' })] : []),
    ...(o.heading === '' ? [] : [el(4, 'AXHeading', o.heading || 'Accept the terms', { value: '1' })]),
    el(4, 'AXCheckBox', 'I accept', { value: o.ticked ? '1' : '0' }), el(4, 'AXTextField', 'Full name', { value: o.typed || '' }),
    el(4, 'AXStaticText', o.clock || '04:59'), ...(o.button === '' ? [] : [el(4, 'AXButton', o.button || 'Continue')])];
};
function mac(o0 = {}) {
  const m = { o: { url: TERMS.url, title: 'Apply - acme web', ...o0 }, ops: [], win: { handle: 4242, title: 'Apply - Browser', process: 'Browser', pid: 42 }, open: true, running: true };
  const area = () => ({ title: m.o.title, url: m.o.url });
  m.request = async (op, q = {}) => {
    m.ops.push(op);
    if (op === 'hello') return { ok: true, platform: m.platform || 'mac', interactive: true };
    if (op === 'windows') return { ok: true, windows: m.open ? [{ ...m.win, minimized: !!m.o.minimized }] : [], foreground: 1 };
    if (op === 'page') return { ok: true, shown: !m.o.missing, page: area() };
    if (op === 'tree' && !m.open) return { ok: false, error: 'gone', text: 'no window open now has that handle', ...(m.platform === 'win' ? { there: !!m.elsewhere } : {}) };
    if (op === 'tree') return { ok: true, window: m.win, elements: page(m.o), page: area(), covered: !!m.o.covered, truncated: !!m.o.cut, ...(m.o.missing ? { pageMissing: true } : {}) };
    if (op === 'resolve') return m.o.button === '' ? { ok: false, error: 'not-found', text: 'no' } : { ok: true, target: { name: 'Continue', type: 'Button', runtimeId: '1' }, point: [1, 1], window: m.win, page: area() };
    if (op === 'bg') return { ok: true, result: 'done' };
    return { ok: true };
  };
  m.close = () => {};
  m.asked = [];
  m.s = new Screen({ helper: m, apps, check: async (r) => { m.asked.push(r); return m.no || { verdict: 'allow' }; }, signedIn: () => true, locked: () => { m.locks = (m.locks || 0) + 1; return !!m.locked; }, there: () => !!m.elsewhere });
  const r = rig({ look: (w, o) => m.s.watchLook(w, o), ended: () => m.s.watchEnded() });
  m.s.now = () => r.t;
  m.s.watcher = r.w;
  return Object.assign(m, { r });
}
const NEVER = new Set(['take', 'focus', 'look', 'click', 'type', 'strip', 'handback', 'watch']);
async function moved(change, a = { ...ask, gone: 'Continue' }, o0 = {}, ms = 5 * MIN) {
  const m = mac(o0);
  const out = await m.s.call('watch', { window: 'Apply', ...a });
  if (out.isError) return text(out);
  m.ops.length = 0;
  Object.assign(m.o, change); if (change.open === false) m.open = false; m.elsewhere = change.elsewhere; m.locked = change.locked;
  return m.r.pass(ms);
}
is('a window: its page went on, and the ghost is told', ['fire address'], await moved({ url: DETAILS.url, heading: 'Your details', button: 'Send' }));
is('...drawn in place, with the same address and title', ['fire heading'], await moved({ heading: 'Your details' }));
is('...and its button gone', ['fire gone'], await moved({ button: '' }));
is('a ticked box, a filled field, a clock, an advert\'s heading: nothing', [[], [], [], []],
   [await moved({ ticked: true }), await moved({ typed: 'Ana' }), await moved({ clock: '03:11' }), await moved({ advert: 'Win a holiday' })]);
is('minimized, locked, its page not shown, or on another desktop: nothing, whatever it reads as', [[], [], [], []],
   [await moved({ minimized: true, url: DETAILS.url }), await moved({ locked: true, url: DETAILS.url }), await moved({ missing: true, button: '' }), await moved({ open: false, elsewhere: true })]);
is('covered: what is not read of the old page is not gone, and a page that did move on is told', [[], ['fire address']],
   [await moved({ covered: true, button: '' }), await moved({ covered: true, url: DETAILS.url })]);
is('another tab in front of it: nothing. Its own tab moved along the strip and gone on: told',
   [[], ['fire address'], ['fire closed']],
   [await moved({ tabs: [['Apply - acme web', false], ['Mail', true]], title: 'Mail', url: 'https://mail.acme-web.example/', heading: 'Inbox', button: '' }),
    await moved({ tabs: [['Mail', false], ['Apply - acme web', true]], url: DETAILS.url }),
    await moved({ tabs: [['Mail', true]], title: 'Mail', url: 'https://mail.acme-web.example/', heading: 'Inbox', button: '' })]);
is('the window closed: said', ['fire closed'], await moved({ open: false }));
is('a page cut short is asked for the one name before it is called gone', [[], ['fire gone']],
   [await (async () => { const m = mac({ cut: true }); await m.s.call('watch', { window: 'Apply', ...ask, gone: 'Continue' }); m.o.button = 'x'; return m.r.pass(5 * MIN); })(), await moved({ button: '' }, undefined, { cut: true })]);
{
  const m = mac();
  await m.s.call('tree', { window: 'Apply' });
  const out = await m.s.call('watch', { handle: 4242, ...ask, gone: 'Continue' });
  is('the tool answers at once: end your turn, never ask them to write, and the screen is theirs again',
     [undefined, true, true, false], [out.isError, /end your turn/.test(text(out)), /Never ask them to write/.test(text(out)), m.s.taken]);
  is('...asked first as a look, with the window and nothing of the page', ['watch', { title: 'Apply - Browser', process: 'Browser' }], [m.asked.at(-1).action, m.asked.at(-1).window]);
  m.ops.length = 0; m.locks = 0;
  await m.r.pass(10 * MIN);
  is('ten minutes of a page that stands still start no process to ask about the lock', 0, m.locks);
  const n = (op) => m.ops.filter(x => x === op).length;
  is('ten minutes of looks take no mouse, no focus, no picture and no banner', [], [...new Set(m.ops)].filter(x => NEVER.has(x)));
  is('...and most of them are the cheap question, not the whole page', [true, true], [n('page') > n('tree'), n('tree') >= 20]);
  const click = await m.s.call('click', { name: 'Continue', handle: 4242 });
  m.o.url = DETAILS.url;
  is('the ghost works in that window: the watch ends, it is said in the answer, and nothing wakes it after', [true, true, ['end']], [/watch there has ended/.test(text(click)), m.r.w.w === null, await m.r.pass(5 * MIN)]);
  const n1 = mac(); await n1.s.call('watch', { window: 'Apply', ...ask }); n1.ops.length = 0;
  n1.o.url = DETAILS.url; await n1.r.pass(MIN);
  is('...and when one ends, what was asked of the browser for it is given back', ['release', false], [n1.ops.at(-1), n1.s.taken]);
}
{
  const m = mac(); m.no = { verdict: 'deny', reason: 'the owner turned Use the screen off' };
  const out = await m.s.call('watch', { window: 'Apply', ...ask });
  is('a no is a no: nothing is watched', [true, []], [out.isError === true && /turned Use the screen off/.test(text(out)), m.r.told]);
}
{
  // Windows: no `page` of its own, the page a Document whose value is its address, a heading a kind of text.
  const m = mac(); m.platform = 'win';
  let heading = 'Accept the terms', front = true;
  const ask0 = m.request;
  m.request = async (op, q) => (op !== 'tree' || !m.open ? ask0(op, q) : (m.ops.push(op), { ok: true, window: m.win, elements: [{ depth: 0, name: 'Apply - Browser', type: 'Window' },
    { depth: 1, name: 'Apply - acme web', type: 'TabItem', selected: front }, { depth: 1, name: 'Mail', type: 'TabItem', selected: !front },
    { depth: 2, name: 'Apply', type: 'Document', value: front ? TERMS.url : 'https://mail.acme-web.example/' }, { depth: 3, name: front ? heading : 'Inbox', type: 'Text', kind: 'encabezado' }, { depth: 3, name: 'Continue', type: 'Button' }] }));
  await m.s.call('watch', { window: 'Apply', ...ask });
  const none = await m.r.pass(2 * MIN); front = false; const other = await m.r.pass(2 * MIN); front = true;
  m.open = false; m.elsewhere = true; const desk = await m.r.pass(2 * MIN); m.open = true;
  heading = 'Your details';
  is('a PC\'s window: the page as it was, another tab, another desktop: nothing; its next step: told', [[], [], [], ['fire heading']], [none, other, desk, await m.r.pass(MIN)]);
}

// ── the ghost's own browser, with a real one ────────────────────────────────────────────────────
const found = findBrowser();
if (!found.ok) skipRow('the ghost\'s own browser, watched', found.text);
else {
  let at = '';
  const site = http.createServer((q, a) => {
    const u = new URL(q.url, 'http://x');
    a.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (u.pathname === '/advert') return a.end(`<h1 id=h>Advert 1</h1><script>let n=1;setInterval(()=>{h.textContent='Advert '+(++n)},50)</script>`);
    if (u.pathname === '/details') return a.end('<title>Details</title><h1>Your details</h1><input name=n><button>Send</button>');
    a.end(`<title>Terms</title><div style="height:3000px"><p id=clock>04:59</p><h1>Accept the terms</h1><iframe src="/advert"></iframe>
      <label><input type=checkbox id=ok> I accept</label><input id=name><input id=pw type=password value="Pw-quiet-tern-1">
      <div id=spin></div><button id=go onclick="location='/details'">Continue</button><div id=host></div></div>
      <script>setInterval(()=>{clock.textContent=String(Math.random())},50)</script>`);
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${site.address().port}`;
  // A ghost's browser loads nothing of this machine's; the suite's own site is let through by its port.
  process.env.GHOSTFLEET_BROWSER_STUB_PORTS = String(site.address().port);
  const dir = path.join(tmp, 'steady-heron'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug: 'steady-heron', created: 1 }));
  const gb = new GhostBrowser({ dir, check: async () => ({ verdict: 'allow' }), fill: async () => ({}), signins: async () => ({ signins: [] }) });
  const mk = () => { const r = rig({ tool: 'browser', look: (w, o) => gb.watchLook(w, o), serial: (fn) => gb.serial(fn), held: () => gb.mode !== 'headless' || gb.handover }); gb.watcher = r.w; return r; };
  // The owner's hands in the page, as a page takes them.
  const does = async (js) => { const pg = gb.page(); const x = await gb.callOn(pg.sessionId, 'Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }); await new Promise(r => setTimeout(r, 400)); return x.result?.value; };
  const on = async (a = { ...ask, gone: 'Continue' }) => { const r = mk(); const o = await gb.call('open', { url: `${at}/terms` }); const s = await gb.call('watch', a); if (s.isError) throw new Error(`${text(o)} / ${text(s)}`); r.said = text(s); return r; };
  try {
    let r = await on();
    is('its own browser: the tool answers at once, for the page it is on', [true, true], [/Watching this page/.test(r.said), /end your turn/.test(r.said)]);
    await does('ok.click(); name.value="Ana"; scrollTo(0, 900); spin.innerHTML=\'<i role=progressbar></i>\'; 1');
    is('...a ticked box, a filled field, a scroll, a running clock, an advert\'s heading and a spinner: nothing', [[], true], [await r.pass(5 * MIN), await does('ok.checked && scrollY > 0')]);
    await does('go.click(); 1');
    is('...the owner presses Continue and the page goes on: told', ['fire address'], await r.pass(MIN));
    r = await on(); await does('go.remove(); 1');
    is('...the button taken away in place: told', ['fire gone'], await r.pass(MIN));
    r = await on({ ...ask, appears: 'Date of birth' }); await does('host.attachShadow({mode:"open"}).innerHTML="<p>Date of birth</p>"; 1');
    is('...words it named, drawn in a shadow root: told', ['fire appeared'], await r.pass(MIN));
    r = await on({ ...ask, gone: '' }); await does('name.value = "x"; pw.value = "Pw-quiet-tern-2"; 1');
    const secret = await gb.watchRead(gb.page(), { gone: 'Pw-quiet-tern', appears: 'Ana' });
    is('...what a field holds is never looked in, a password\'s or any other\'s', [false, false, []], [secret.there, secret.shown, await r.pass(MIN)]);
    gb.remember('Accept the terms');
    const raw = await gb.watchRead(gb.page(), { gone: 'Accept the', appears: 'Continue' });
    is('...a value a sign-in filled cannot be guessed at through a watch, and the rest of the page is still read', [false, true, '[secret]'], [raw.there, raw.shown, raw.heading]);
    gb.forget();

    r = await on(); gb.mode = 'view';
    const theirs = await gb.call('tree'), mine = await gb.call('watch', { ...ask, gone: 'Continue' });
    await does('go.click(); 1');
    const heldBack = (await r.pass(2 * MIN)); gb.mode = 'headless';
    is('the owner has it: every tool waits but this one, and the step they do is told once they give it back', [true, undefined, [], ['fire address']], [theirs.isError, mine.isError, heldBack, await r.pass(MIN)]);

    // A watch whose time runs out wakes the ghost while the owner still has it, and that gives nothing back:
    // only the owner's own hands do (GhostBrowser hide), whatever message comes.
    r = await on(); gb.mode = 'view';
    const ran = await r.pass(31 * MIN);
    const out = []; for (const [tool, a] of [['tree', {}], ['open', { url: `${at}/terms` }], ['click', { ref: 'e1' }]]) out.push(text(await gb.call(tool, a)) === OWNER_HAS);
    is('...and a wake while they have it gives the ghost nothing back: every tool still says it is theirs', [['fire time'], [true, true, true], 'view'], [ran, out, gb.mode]);
    gb.mode = 'headless';

    r = await on();
    const tabs = await gb.call('open', { url: `${at}/details`, tab: 'new' });
    is('work in another tab leaves the watch on its own', [true, []], [!/watch there has ended/.test(text(tabs)), await r.pass(MIN)]);
    await gb.call('focus', { tab: 1 });
    const typed = await gb.call('key', { key: 'tab' });
    is('...work in its page ends it, and says so', [true, ['end'], true], [/watch there has ended/.test(text(typed)), await r.pass(5 * MIN), r.w.w === null]);

    // Closed and opened again to be given back, as a window is (relaunch): the step done before that, on
    // a page that keeps no address for it, is seen first.
    r = await on(); await does('go.remove(); 1'); gb.mode = 'visible'; gb.b.visible = false;
    await gb.serial(() => gb.relaunch(false)); gb.mode = 'headless';
    is('a step done in place, and the browser given back before the next look: still told', ['fire gone'], await r.pass(MIN));
    r = await on(); await gb.serial(() => gb.relaunch(false));
    is('...and a browser given back with nothing done says nothing, its tab found again', [[], true], [await r.pass(2 * MIN), gb.watched === gb.current && !!gb.watched]);

    await gb.b.cdp.send('Target.createTarget', { url: 'about:blank' }).catch(() => {});
    await gb.b.cdp.send('Target.closeTarget', { targetId: gb.watched });
    await new Promise(x => setTimeout(x, 400));
    is('its tab closed: said', ['fire closed'], await r.pass(MIN));

    // THE PRICE OF IT, measured where this runs: one look at a page, in this process and in the browser.
    r = await on();
    const t0 = process.hrtime.bigint(), c0 = process.cpuUsage(), N = 100;
    for (let i = 0; i < N; i++) await gb.watchLook(r.w.w, { sure: true });
    const cpu = process.cpuUsage(c0), wall = Number(process.hrtime.bigint() - t0) / 1e6;
    process.stderr.isTTY && process.stderr.write(`one look: ${(wall / N).toFixed(1)} ms, ${((cpu.user + cpu.system) / 1000 / N).toFixed(2)} ms of CPU here\n`);
    is('one look at a page is cheap: under a fifth of a second even on a loaded runner', true, wall / N < 200);
    r.looks = 0; await r.pass(29 * MIN);
    is('half an hour is a few hundred looks', true, r.looks > 150 && r.looks < 400);
  } catch (e) { is('the browser rows ran', 'yes', String(e && e.stack || e).slice(0, 600)); }
  await gb.serial(() => gb.stop()).catch(() => {});
  site.close(); site.closeAllConnections?.();
}

process.stdout.write(`${rows.join('\n')}\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
