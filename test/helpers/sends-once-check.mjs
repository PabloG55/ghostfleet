#!/usr/bin/env node
// test/helpers/sends-once-check.mjs — a request reaches a session once, its answer is filed under it, and the
// assistant leaves the page alone. The real client in a real browser, against a server that counts.
//
//     node test/helpers/sends-once-check.mjs                    # one "name <US> want <US> got" row per check
//     node test/helpers/sends-once-check.mjs --only place,look  # these, or one part of one: --only follow-late
//     node test/helpers/sends-once-check.mjs --web <dir>        # another built client (how each row was seen red)
//     node test/helpers/sends-once-check.mjs --slow 6           # every page's CPU that many times slower
//
// WHAT IS COUNTED IS WHAT ARRIVED. Every row about a send reads the server's own list of the fleet_send calls it
// took, never what the page drew: a page that says "sent" once over two sends is the fault, not the proof. The
// server loses an answer the way a dropped line does (the words are in the session, and the socket closes with
// nothing said), refuses a send outright, reads slowly, and fails a read, each for one session.
//   EACH FAULT HAS ITS CALM ROW BESIDE IT: one tap still sends once, a message that truly never left is still sent,
// a session that starts to work soon after a request is still opened, a desk's panels still stay. A client that did
// nothing at all would pass the other half.
//
// Scenarios: place (a place tapped twice), early (one tapped while the page beside it changes), look (a request whose answer was lost), chat and queue ("Try again"),
// list (what is done to the list while it is being read), filed (whose answer it was), clear (the answered ones
// taken away), follow (when the page may move), panels (a session tapped from a panel), voice (Voice mode's turn).
import fs from 'node:fs';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../../lib/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const ONLY = opt('--only').split(',').filter(Boolean);
const US = '\x1f';
// A row goes to the scenario that is running, and is printed in the order they are written below, whichever ends first.
const rowsOf = new AsyncLocalStorage();
const is = (name, want, got) => rowsOf.getStore().push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const now = () => Math.floor(Date.now() / 1000);
const plain = (s) => String(s || '').replace(/^\[(?:voice|typed)\][^\n]*\n\n/, '').replace(/\s+/g, ' ').trim();

// ── the server ──────────────────────────────────────────────────────────────
async function server() {
  const card = (name, over = {}) => ({ name, label: null, status: 'ready', folder: name, branch: 'main', agent: 'claude', pr: null, msg: '', age: 60, attached: false,
    sched: null, limit_at: null, lead: name === 'master', exited: false, parent: null, workers: null, sub_head: false, ...over });
  const st = {
    cards: { 'acme-api': [card('master'), card('api-fix'), card('docs-pass')], 'acme-web': [card('master'), card('checkout')], toolbox: [card('master')] },
    convo: {}, queue: {}, items: [], prompts: {},
    sent: [],                  // every fleet_send that arrived: { at, to, prompt }
    ledger: [],                // every fleet_ledger call
    lose: () => false,         // (to, nth) → the words arrive and the answer does not
    refuse: () => false,       // (to, nth) → turned away before anything was typed
    hang: () => '',            // (nth try) → 'before' or 'after' the words are in the session, no answer until letGo()
    letGo: [],
    tries: 0,
    slowSend: 0,               // ms before a send is answered
    slowWorker: 0,             // ms before the app's worker (sw.js) is answered
    slowRead: () => 0,         // (to) → ms before a conversation read is answered, with what it held when asked
    failRead: () => false,     // (to) → the read fails
    window: 0,                 // the server reads only the last so many messages of a conversation, 0 for all
    reads: [],                 // every conversation read: { to, limit, before }
    hears: 'check the tests',  // what the machine hears
    heard: 0,
  };
  const say = (to, role, text, ts = now()) => { (st.convo[to] ||= []).push({ ts, role, text }); };
  // `connection: close`: on a connection it has used before, Chrome answers a dropped line by sending the same POST
  // again by itself, below the page. Those would be counted here as the client's, and are not.
  const json = (res, code, j) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify(j)); };
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, q = (k) => u.searchParams.get(k) || '';
    if (!p.startsWith('/api/')) {
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return setTimeout(fs.readFile, p === '/sw.js' ? st.slowWorker : 0, f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    const project = q('project'), to = `${project}/${q('session')}`, cards = st.cards[project] || [];
    if (p === '/api/health') return json(res, 200, { ok: true, version: 'sends-once-check' });
    if (p === '/api/projects') return json(res, 200, { ok: true, hosts: [], jarvis_enabled: false, projects: Object.keys(st.cards).map(name => ({ name, profile: 'work', path: `/Users/you/gf-demo/${name}`, agent: null, model: null, sched: null,
      sessions: { need: 0, working: 0, parked: 0, total: st.cards[name].length }, session_list: st.cards[name].map(c => ({ name: c.name, status: c.status, ts: now() - 60, lead: c.lead })) })) });
    if (p === '/api/grid') return json(res, 200, { ok: true, project, profile: 'work', counts: {}, cards });
    if (p === '/api/settings') return json(res, 200, { global_nudge: false, sessions: {} });
    if (p === '/api/ui-mode') return json(res, 200, { ok: true, mode: 'ghostfleet', ask: false });
    if (p === '/api/waiting') return json(res, 200, { ok: true, items: st.items, away: [] });
    if (p === '/api/voice') return json(res, 200, { ok: true, voice: { ready: true, why: null, fix: null }, speak: { ready: false, why: null, fix: null }, machine: 'laptop' });
    if (p === '/api/voice/hear') { req.resume(); return req.on('end', () => { st.heard++; json(res, 200, { ok: true, text: st.hears, ms: 1 }); }); }
    if (p === '/api/pane') return json(res, 200, { ok: true, project, session: q('session'), scrollback: 0, at: now(), pane: '', prompt: st.prompts[to] || null });
    if (p === '/api/session') {
      const limit = Number(q('limit')) || 20, before = q('before'), whole = st.convo[to] || [], cut = !!st.window && whole.length > st.window, all = cut ? whole.slice(-st.window) : whole.slice();
      st.reads.push({ to, limit, before });
      // A mark that is not there is answered with the newest page, as bin/fleet-read does.
      const mark = before ? all.findIndex(m => String(m.ts) === before) : -1, end = mark < 0 ? all.length : mark, start = Math.max(0, end - limit);
      const body = { ok: true, session: q('session'), total: all.length, window_truncated: cut, messages: all.slice(start, end), next_before: start > 0 ? String(all[start].ts) : null, ...(before ? {} : { queue: (st.queue[to] || []).slice() }) };
      const fail = st.failRead(to);
      return setTimeout(() => (fail ? json(res, 502, { ok: false, text: 'the session could not be read' }) : json(res, 200, body)), st.slowRead(to));
    }
    if (p === '/api/verb') {
      let raw = '';
      req.on('data', c => { raw += c; });
      return req.on('end', () => {
        const { tool, args: a } = JSON.parse(raw);
        if (tool === 'fleet_ledger') { st.ledger.push(a); return json(res, 200, { ok: true, text: 'ok' }); }
        if (tool !== 'fleet_send') return json(res, 400, { ok: false, text: `unexpected ${tool}` });
        const at = `${a.project}/${a.session}`, nth = st.sent.filter(x => x.to === at).length + 1, hung = st.hang(++st.tries);
        if (hung) st.letGo.push(() => req.socket.destroy());
        if (hung === 'before') return;
        if (st.refuse(at, nth)) return json(res, 400, { ok: false, text: 'the session is not there' });
        st.sent.push({ at: now(), to: at, prompt: a.prompt });
        say(at, 'user', a.prompt);
        if (hung) return;
        if (st.lose(at, nth)) return setTimeout(() => req.socket.destroy(), 60);
        setTimeout(() => json(res, 200, { ok: true, text: 'sent' }), st.slowSend);
      });
    }
    return json(res, 404, { ok: false, text: 'not in the fake' });
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { st, say, card, base: `http://127.0.0.1:${s.address().port}`, close: () => { try { s.closeAllConnections?.(); s.close(); } catch {} } };
}

// ── one browser, and a window and a server per scenario ────────────────────────
//   SEVERAL AT ONCE: most of this check is waiting for the app's own clocks (an answer's pause, a list read every ten
// seconds, a session looked at every three), and one after another they were four minutes. Each server has a port of its
// own, so each has a storage of its own.
//   IN A WINDOW OF ITS OWN, and not in a tab: tabs of one window are behind each other, and told that it is in front or
// not, one of those was drawn once a second as others opened and closed. The page called itself visible all the while. Red
// on Linux only: a change of screen waited 1.6 s for its first frame, and until then a page takes no tap (motion.js).
const windowOfItsOwn = async () => {
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true });
  const w = browser.session(sessionId);
  for (const m of ['Page.enable', 'Runtime.enable', 'Log.enable']) await w.call(m);
  return { ...w, sessionId, targetId };
};
const AT_ONCE = Number(opt('--at-once')) || 5, SLOW = Number(opt('--slow')) || 1;
const PLANNED = [];
const scenario = (...a) => { PLANNED.push(a); };
let browser = null;
// A request on this device's list, as web/src/tasks.js keeps it.
const task = (id, over) => ({ id, at: now() - 60, from: now() - 60, title: id, text: id, voice: false, project: '', session: '', context: '', why: '',
  question: 'Which project is this for?', options: ['acme-api', 'acme-web'], status: 'ask', hidden: false, replies: [], live: '', ...over });
const init = (keep) => `(() => {
  try {
    sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'sends-once-token', exp: Date.now() / 1000 + 3600 }));
    if (!localStorage.getItem('sends-once')) { localStorage.setItem('sends-once', '1');
      for (const [k, v] of Object.entries(${JSON.stringify(keep)})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); }
  } catch {}
  // WHAT A RED ROW NEEDS TO SAY WHY (why, below): where each press landed and what was drawn there, what the row of the
  // request showed and when, what was written to the list, and whether the page draws at all.
  const T = window.__log = [], at = () => Math.round(performance.now()), ids = new WeakMap(); let n = 0, frames = 0, last = 0;
  const id = (x) => { if (!ids.has(x)) ids.set(x, ++n); return '#' + ids.get(x); };
  window.__called = (x) => { if (!x) return 'nothing'; const c = x.closest('.pchip') || x; return c.tagName.toLowerCase() + '.' + String(c.getAttribute('class') || '').trim().split(/\\s+/).join('.') + id(c) + (c.matches('.pchip') ? (c.getAttribute('aria-disabled') ? ' dimmed' : ' live') : ''); };
  window.__state = () => 'the browser says ' + Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState').get.call(document) + ', ' + frames + ' frames, the last ' + Math.round(performance.now() - last) + ' ms ago' + (matchMedia('(prefers-reduced-motion: reduce)').matches ? ', less motion asked for' : '');
  window.__drawn = () => frames;
  const tick = () => { frames++; last = performance.now(); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  for (const e of ['pointerdown', 'pointerup', 'pointercancel', 'click']) addEventListener(e, (x) => T.push(at() + ' ' + e + ' at ' + window.__called(x.target) + (x.isTrusted ? '' : ' (passed on)')), true);
  let was = ''; new MutationObserver(() => { const li = document.querySelector('.rail .tk'), c = li?.querySelector('.pchip'), v = li ? (li.querySelector('.tk-state')?.textContent || '') + ', ' + (c ? window.__called(c) + ' at y ' + Math.round(c.getBoundingClientRect().y) : 'no places') : 'no request'; if (v !== was) { was = v; T.push(at() + ' the row: ' + v); } }).observe(document, { subtree: true, childList: true, attributes: true });
  const put = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'gf.tasks') try { T.push(at() + ' the list: ' + JSON.parse(v).map(t => t.status).join(' ')); } catch {} return put.call(this, k, v); };
  // A first frame that is late, as on a phone that draws slowly: __late ms more until a change of screen is drawn.
  const start = Document.prototype.startViewTransition;
  if (start) Document.prototype.startViewTransition = function (f) { window.__moves = (window.__moves || 0) + 1; return start.call(this, async () => { await f(); if (window.__late) await new Promise(r => setTimeout(r, window.__late)); }); };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  window.__hide = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
  // A microphone that says what the check tells it to: __voice(true) is a loud tone, and false is silence.
  let gain = null;
  window.__voice = (on) => { window.__loud = !!on; if (gain) gain.gain.value = on ? 0.3 : 0; };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => {
    const c = new AudioContext(), o = c.createOscillator(), d = c.createMediaStreamDestination();
    gain = c.createGain(); o.frequency.value = 220; gain.gain.value = window.__loud ? 0.3 : 0; o.connect(gain); gain.connect(d); o.start();
    window.__mics = (window.__mics || 0) + 1;
    return d.stream;
  };
})();`;

//   MOTION IS ASKED FOR, NEVER INHERITED. A macOS runner's Chrome says that its reader wants less of it, motion.js then makes
// a change of screen at once, and there is no first frame to wait for: four rows of `early` were red there on a client that
// was right.
async function play(name, { size = [390, 844], keep = {}, at = '#/', setup = () => {}, motion = 'no-preference' }, run) {
  const d = await server();
  setup(d.st, d);
  let b = null;
  try {
    const phone = size[0] < 900;
    b = await windowOfItsOwn();
    await b.call('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: phone });
    await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
    if (SLOW > 1) await b.call('Emulation.setCPUThrottlingRate', { rate: SLOW });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: init({ 'gfw.lang': 'en', 'gfw.rail': '0', 'gfw.asOpen': '0', 'gfw.voiceOut': 'false', ...keep }) });
    await b.call('Page.navigate', { url: `${d.base}/${at}` });
    const until = async (fn, a, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await b.evaluate(fn, a).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(40); } };
    const wait = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await sleep(40); } return null; };
    if (!await until(() => !!document.querySelector('.app .main'), null, 20000)) { is(`${name}: the app opened`, true, false); return; }
    // A press at a place, as a finger or a mouse makes it: whatever is drawn there takes it.
    const press = async (p, finger = false, between = null) => {
      if (!p) return;
      const [x, y] = p;
      for (const type of finger ? ['touchStart', 'touchEnd'] : ['mousePressed', 'mouseReleased']) {
        await b.evaluate(([w, u, v]) => __log.push(`${Math.round(performance.now())} ${w} ${Math.round(u)},${Math.round(v)} on ${__called(document.elementFromPoint(u, v))}; ${__state()}`), [type, x, y]);
        if (finger) await b.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [] });
        else await b.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        if (between) { await between(); between = null; }
      }
    };
    const spot = (sel, text) => b.evaluate(([s, w]) => { const n = [...document.querySelectorAll(s)].find(x => !w || x.textContent.includes(w)); if (!n) return null; n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, [sel, text]);
    const tap = async (sel, text) => { let was = ''; const at = await wait(async () => { const p = await spot(sel, text), same = p && String(p) === was; was = String(p); return same && p; }); if (!at) return false; await press(at); return true; };
    const kept = () => b.evaluate(() => JSON.parse(localStorage.getItem('gf.tasks') || '[]').filter(x => !x.done));
    const one = async (id) => (await kept()).find(x => x.id === id) || null;
    const type = async (sel, text) => { await b.evaluate((s) => document.querySelector(s)?.focus(), sel); await b.call('Input.insertText', { text }); await sleep(60); };
    const hash = () => b.evaluate(() => location.hash);
    const to = (x) => d.st.sent.filter(s => s.to === x);
    await run({ b, d, st: d.st, until, wait, press, spot, tap, kept, one, type, hash, to });
    await why(b);
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) throw e;
    is(`${name}: ran`, 'yes', `no: ${String((e && e.stack) || e).split('\n').slice(0, 2).join(' ')}`);
  } finally { if (b) await browser.call('Target.closeTarget', { targetId: b.targetId }).catch(() => {}); d.close(); }
}
// A red row ends in what its page saw: a tap that was lost here and not on another machine cannot be asked again.
async function why(b) {
  const mine = rowsOf.getStore(), red = mine.map((l, i) => [i, l.split(US)]).filter(([, [, want, got]]) => want !== got).map(([i]) => i);
  if (!red.length) return;
  const saw = await b.evaluate(async () => { const f = __drawn(); await new Promise(r => setTimeout(r, 1000)); return `${__drawn() - f} frames a second; ${__state()}; in the page: ${[...document.querySelector('.app')?.children || []].map(__called).join(' ') || 'nothing'}; ${__log.slice(-40).join(' | ')}`; }).catch(e => `the page does not say: ${e.message}`);
  for (const i of red) mine[i] += ` ... ${saw.replace(/\s+/g, ' ')}`;
}
const RAIL = { 'gfw.rail': '1' };
const openRail = (o) => o.until(() => !!document.querySelector('.rail .tk'));
// The place's button on the row of the request called `id`.
// `live`: only once it takes a tap (ui.jsx useStill).
const chip = (o, id, place, live = false) => o.b.evaluate(([w, p, l]) => { const li = [...document.querySelectorAll('.rail .tk')].find(x => x.textContent.includes(w)), n = li && [...li.querySelectorAll('.pchip')].find(x => x.textContent === p); if (!n || (l && n.getAttribute('aria-disabled') === 'true')) return null; const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, [id, place, live]);
// Until its button takes a tap, and not for a time: a page that froze for half a second hands over the tap before the
// timer that was due, so the button is still dimmed under it, and rightly takes nothing. Red on a busy runner.
const ready = (o, id, place) => o.wait(() => chip(o, id, place, true), 15000);
// A tap on a button that takes one, and whether it was taken: its row stops asking. Never tapped again here, because a
// live button that does nothing is a request that was not sent and looks as if it had been.
const give = async (o, id, place) => {
  const at = await ready(o, id, place);
  await o.b.evaluate((w) => {
    window.__taken = false;
    const seen = new MutationObserver(() => { if (![...document.querySelectorAll('.rail .tk')].find(x => x.textContent.includes(w))?.querySelector('.pchip')) { window.__taken = true; seen.disconnect(); } });
    seen.observe(document.body, { subtree: true, childList: true });
  }, id);
  await o.press(at);
  return !!(await o.until(() => window.__taken, null, 5000));
};

const RUN = {
  // ── 1. a place tapped twice ───────────────────────────────────────────────
  async place() {
    const list = [task('check the invoice export'), task('tidy the release notes', { at: now() - 30 })];
    await scenario('place', { keep: { ...RAIL, 'gf.tasks': list }, setup: (st) => { st.slowSend = 400; } }, async (o) => {
      await openRail(o);
      const at = await ready(o, 'check the invoice', 'acme-api');
      await o.press(at); await sleep(120); await o.press(at);
      await sleep(3500);
      is('a place tapped twice sends the request once', 1, o.to('acme-api/master').filter(x => plain(x.prompt) === 'check the invoice export').length);
      is('...and the second tap sends nothing else', 1, o.st.sent.length);
      const next = await ready(o, 'tidy the release', 'acme-web');
      await o.press(next);
      await o.wait(() => o.to('acme-web/master').length);
      await sleep(1200);
      is('a place tapped once, calmly, sends it once', ['tidy the release notes'], o.to('acme-web/master').map(x => plain(x.prompt)));
    });
    // A quick server: the row is gone from under the finger before the second tap lands.
    await scenario('place, quick', { keep: { ...RAIL, 'gf.tasks': list } }, async (o) => {
      await openRail(o);
      const at = await ready(o, 'check the invoice', 'acme-api');
      await o.press(at); await sleep(330); await o.press(at);
      await sleep(3000);
      is('two quick taps never give a place to the request that moves up', ['check the invoice export'], o.st.sent.map(x => plain(x.prompt)));
    });
  },

  // ── 1b. a place tapped while the page beside it changes ───────────────────
  //   Until a change of screen has drawn its first frame the browser gives every tap to <html>. That is two frames, or as
  // long as a slow machine takes, so it is held open here (__late) and tapped in the middle.
  async early() {
    const list = [task('check the invoice export')];
    const clicks = (o) => o.b.evaluate(() => __log.filter(x => / click at button\.pchip/.test(x)).length);
    const away = async (o, hash, p, late = 700) => {
      await o.b.evaluate(([h, l]) => { window.__late = l; location.hash = h; }, [hash, late]);
      return !!(await o.until(([x, y]) => document.elementFromPoint(x, y) === document.documentElement, p, 3000));
    };
    //   Chrome keeps a finger's click until the first frame, so that row is not red for a lost one (WebKit does lose it). It
    // is red when the button gets two: the browser's and the one motion.js passes on.
    for (const [name, size, finger, straddles] of [['a mouse at a desk', [1500, 850]], ['a press that began before the change', [1500, 850], false, true], ['a finger on a phone', [390, 844], true]]) {
      await scenario(`early, ${name}`, { size, at: '#/p/acme-api', keep: { ...RAIL, 'gf.tasks': list } }, async (o) => {
        if (finger) await o.b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await openRail(o);
        const at = await ready(o, 'check the invoice', 'acme-web');
        let shut = false;
        const go = async () => { shut = await away(o, '#/activity', at); };
        if (!straddles) await go();
        await o.press(at, finger, straddles ? go : null);
        await o.wait(() => o.st.sent.length, 5000); await sleep(900);
        is(`${name}: a place tapped before the page beside it has drawn its change is one click on it, and sends the request, once`, [true, 1, ['acme-web/master']], [shut, await clicks(o), o.st.sent.map(x => x.to)]);
      });
    }
    // A reader who asked for less motion gets the change at once, with no moment closed to a tap: the page changes between
    // the press and the release, nothing is animated, and there is nothing for motion.js to pass on.
    await scenario('early, less motion', { size: [1500, 850], at: '#/p/acme-api', keep: { ...RAIL, 'gf.tasks': list }, motion: 'reduce' }, async (o) => {
      await openRail(o);
      const at = await ready(o, 'check the invoice', 'acme-web'), title = () => o.b.evaluate(() => document.querySelector('.main h1')?.textContent || '');
      const was = await title(); let now = '';
      await o.press(at, false, async () => { await o.b.evaluate(() => { location.hash = '#/activity'; }); now = await o.wait(async () => { const n = await title(); return n !== was && n; }, 3000); });
      await o.wait(() => o.st.sent.length, 5000); await sleep(900);
      is('less motion asked for: a place tapped as the page beside it changes, at once, is one click on it too, and sends the request, once', ['Activity', 0, 1, ['acme-web/master']], [now, await o.b.evaluate(() => window.__moves || 0), await clicks(o), o.st.sent.map(x => x.to)]);
    });
    // The home page's line about notifications is drawn with the change, and "Not now" takes it away.
    //   THE LINE IS NOT KNOWN TO BE WANTED UNTIL THE APP'S WORKER IS IN (push.js state), and every scenario installs one. The
    // page was changed 0.9 s after it opened and the button's place read once: on a slow runner there was no button yet,
    // nothing was pressed, and the row was red with the app at no fault. So the worker is late here on every machine, and
    // the line is seen on the home page first; then away, and back.
    //   What this is about is a press WHILE the page takes none. One that came after it, or was never made, has measured
    // nothing, and the row says so.
    await scenario('early, the page itself', { size: [1500, 850], at: '#/', keep: RAIL, setup: (st) => { st.slowWorker = 1500; } }, async (o) => {
      const line = () => o.spot('.main .btn', 'Not now'), IN_IT = 'a press while the page took none';
      const offered = !!(await o.wait(line, 20000));
      await o.b.evaluate(() => { location.hash = '#/activity'; });
      await o.until(() => /Activity/.test(document.querySelector('.main h1')?.textContent || '') && !document.querySelector('.notify-bar') && !document.documentElement.dataset.vt);
      const shut = await away(o, '#/', [700, 300], 2500);
      const seen = shut && await o.until(([x, y]) => {
        if (document.elementFromPoint(x, y) !== document.documentElement) return 'over';
        const r = [...document.querySelectorAll('.main .btn')].find(n => n.textContent.includes('Not now'))?.getBoundingClientRect();
        return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
      }, [700, 300], 5000);
      if (Array.isArray(seen)) await o.press(seen);
      const on = await o.b.evaluate(() => __log.filter(x => / pointerdown at /.test(x)).pop()?.split(' at ')[1] || '');
      await sleep(1500);
      const how = !offered ? 'nothing measured: the home page never had the button' : !shut ? 'nothing measured: the page never stopped taking taps' : !seen ? 'nothing measured: the button never came'
        : seen === 'over' ? 'nothing measured: the page took taps again before the button came' : /^html\b/.test(on) ? IN_IT : `nothing measured: the press landed on ${on || 'nothing'}`;
      is('...and one on the screen that is changing presses nothing the person had not seen', [IN_IT, true], [how, !!(await line())]);
      const there = await line();
      await o.press(there);
      is('...which takes the tap once it is there', true, !!there && !!(await o.wait(async () => !(await line()), 3000)));
    });
  },

  // ── 2. a request whose answer was lost ────────────────────────────────────
  async look() {
    const list = [task('check the invoice export')];
    await scenario('look', { keep: { ...RAIL, 'gf.tasks': list }, setup: (st) => { st.lose = (to, n) => n === 1; } }, async (o) => {
      await openRail(o);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => (await o.one('check the invoice export'))?.status === 'failed');
      is('a request whose answer was lost did arrive, and is not known to have', [1, 'failed'], [o.st.sent.length, (await o.one('check the invoice export'))?.status]);
      const says = await o.b.evaluate(() => document.querySelector('.rail .tk')?.innerText.replace(/\s+/g, ' ') || '');
      is('...and its row does not say that it did not arrive, nor why in the browser\'s words', 'I do not know whether it reached acme-api', /did not (arrive|reach)|failed to fetch/i.test(says) ? says : says.match(/I do not know whether it reached acme-api/)?.[0] ?? says);
      // The look fails: nothing is sent, and it is said.
      o.st.failRead = () => true;
      await give(o, 'check the invoice', 'acme-api');
      const told = !!(await o.until(() => /was not sent again/.test(document.querySelector('.rail .tk-q')?.textContent || '')));
      await sleep(700);
      is('its place tapped while the session cannot be read: nothing is sent', 1, o.st.sent.length);
      is('...and the row says that it was not', true, told);
      o.st.failRead = () => false;
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => !['failed', 'sending', 'ask'].includes((await o.one('check the invoice export'))?.status));
      await sleep(500);
      is('its place tapped again: the session is not sent it twice', 1, o.st.sent.length);
      is('...and the request is known to be there', true, ['sent', 'working', 'replied'].includes((await o.one('check the invoice export'))?.status));
    });
    // The same words said an hour before are not this request, and one that never left is sent.
    await scenario('look, never left', { keep: { ...RAIL, 'gf.tasks': list }, setup: (st, d) => { let n = 0; st.refuse = () => ++n === 1; d.say('acme-api/master', 'user', '[typed] You, from ghostfleet.\n\ncheck the invoice export', now() - 3600); } }, async (o) => {
      await openRail(o);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => (await o.one('check the invoice export'))?.status === 'failed');
      is('a request the session refused did not arrive', [1, 0], [o.st.tries, o.st.sent.length]);
      const taken = await give(o, 'check the invoice', 'acme-api');
      await o.wait(() => o.st.sent.length);
      await sleep(1500);
      is('...and its place tapped again sends it, once', [true, 1], [taken, o.st.sent.length]);
    });
    // A send has no time limit, and a line that died never answers it. The list gives up on it after three minutes and
    // asks again, with its buttons live, so a tap on them has to do something.
    for (const [where, name, want] of [['before', 'the words had not got there: they are sent, once', 1], ['after', 'the words had got there: nothing is sent again', 1]]) {
      await scenario(`look, no answer ${where}`, { keep: { ...RAIL, 'gf.tasks': list }, setup: (st) => { st.hang = (n) => (n === 1 ? where : ''); } }, async (o) => {
        await openRail(o);
        await give(o, 'check the invoice', 'acme-api');
        await o.wait(() => o.st.letGo.length);
        await o.b.evaluate(() => { const n = Date.now.bind(Date); Date.now = () => n() + 185e3; });
        await o.wait(async () => (await o.one('check the invoice export'))?.status === 'failed', 15000);
        const taken = await give(o, 'check the invoice', 'acme-api');
        await o.wait(async () => (await o.one('check the invoice export'))?.status === 'sent');
        is(`no answer for three minutes, and its place tapped again: the tap is taken, and ${name}`, [true, want, 'sent'], [taken, o.st.sent.length, (await o.one('check the invoice export'))?.status]);
        for (const f of o.st.letGo) f();
        await sleep(1200);
        is('...and the first try failing at last does not take that back', 'sent', (await o.one('check the invoice export'))?.status);
      });
    }
    // Waiting its turn in the session's queue is there too.
    await scenario('look, queued', { keep: { ...RAIL, 'gf.tasks': list }, setup: (st) => { st.lose = (to, n) => n === 1; } }, async (o) => {
      await openRail(o);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => (await o.one('check the invoice export'))?.status === 'failed');
      const x = o.st.sent[0]; o.st.convo['acme-api/master'] = []; o.st.queue['acme-api/master'] = [{ at: x.at, text: x.prompt }];
      await give(o, 'check the invoice', 'acme-api');
      await sleep(2500);
      is('one that waits its turn there is not sent again', 1, o.st.sent.length);
    });
  },

  // ── 3. "Try again" ────────────────────────────────────────────────────────
  async chat() {
    const talk = (st, d) => { for (let i = 0; i < 6; i++) d.say('acme-api/docs-pass', i % 2 ? 'assistant' : 'user', `earlier ${i}`, now() - 900 + i * 60); };
    const write = async (o, text) => { await o.until(() => !!document.querySelector('.composer textarea') && document.querySelectorAll('.chat .msg').length > 3); await o.type('.composer textarea', text); await o.b.evaluate(() => document.querySelector('.composer button[type=submit]')?.click()); };
    const isFailed = (o, text) => o.until((w) => [...document.querySelectorAll('.chat .msg.me.failed')].some(m => m.textContent.includes(w)), text, 12000);
    await scenario('chat', { at: '#/p/acme-api/s/docs-pass', setup: (st, d) => { talk(st, d); st.lose = (to, n) => n === 1; } }, async (o) => {
      await o.until(() => document.querySelectorAll('.chat .msg').length > 3);
      // Nothing is read between the lost answer and the tap, as when a line has just come back.
      o.st.slowRead = () => 5000;
      await sleep(1500);
      await write(o, 'run the export again');
      is('a message whose answer was lost says it was not sent', true, !!(await isFailed(o, 'run the export again')));
      is('...and is in the session', 1, o.st.sent.length);
      o.st.slowRead = () => 0; o.st.failRead = () => true;
      await o.b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
      await sleep(1500);
      is('tried again while the session cannot be read: nothing is sent', 1, o.st.sent.length);
      is('...it stays marked, with its words', true, !!(await isFailed(o, 'run the export again')));
      is('...and it is said', true, !!(await o.until(() => /was not sent again/.test(document.querySelector('.toasts')?.textContent || ''), null, 3000)));
      // The page's own read is held back, so that the tap is what finds it.
      o.st.failRead = () => false; let held = true; o.st.slowRead = () => (held ? 1500 : 0);
      await o.b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
      await sleep(3500); held = false;
      is('tried again: the session is not sent it twice', 1, o.st.sent.length);
      is('...and it is in the chat once, sent', 1, await o.wait(() => o.b.evaluate(() => { const l = [...document.querySelectorAll('.chat .msg.me')].filter(m => m.textContent.includes('run the export again')); return l.length === 1 && !l[0].matches('.failed, .sending') ? 1 : 0; })));
    });
    await scenario('chat, never left', { at: '#/p/acme-api/s/docs-pass', setup: (st, d) => { talk(st, d); d.say('acme-api/docs-pass', 'user', 'run the export again', now() - 400); let n = 0; st.refuse = () => ++n === 1; } }, async (o) => {
      await write(o, 'run the export again');
      await isFailed(o, 'run the export again');
      is('a message that was refused is not in the session', 0, o.st.sent.length);
      await o.b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
      await o.wait(() => o.st.sent.length);
      await sleep(1500);
      is('...and tried again it is sent, once, whatever was said there before', 1, o.st.sent.length);
      await write(o, 'and a calm one');
      await o.wait(() => o.st.sent.length > 1); await sleep(800);
      is('a message sent once, calmly, arrives once', 1, o.st.sent.filter(x => x.prompt === 'and a calm one').length);
    });
    // Much was said since: it is looked for as far back as the first try.
    await scenario('chat, long ago', { at: '#/p/acme-api/s/docs-pass', setup: (st, d) => { talk(st, d); st.lose = (to, n) => n === 1; } }, async (o) => {
      await o.until(() => document.querySelectorAll('.chat .msg').length > 3);
      o.st.slowRead = () => 6000; await sleep(1500);
      await write(o, 'run the export again');
      await isFailed(o, 'run the export again');
      for (let i = 0; i < 450; i++) o.d.say('acme-api/docs-pass', 'assistant', `step ${i}`, now() + 1 + i);
      o.st.slowRead = () => 0; o.st.reads.length = 0;
      await o.b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
      await sleep(2500);
      is('tried again after 450 more were said there: still not sent twice', 1, o.st.sent.length);
    });
    // ...and further back than the server reads. "Not in what I can see" is not "never arrived".
    for (const [name, moves] of [['chat, out of reach', false], ['chat, a page mark that went', true]]) {
      await scenario(name, { at: '#/p/acme-api/s/docs-pass', setup: (st, d) => { talk(st, d); st.lose = (to, n) => n === 1; } }, async (o) => {
        await o.until(() => document.querySelectorAll('.chat .msg').length > 3);
        o.st.slowRead = () => 6000; await sleep(1500);
        await write(o, 'run the export again');
        await isFailed(o, 'run the export again');
        const more = (n, from) => { for (let i = 0; i < n; i++) o.d.say('acme-api/docs-pass', 'assistant', `step ${from + i}`, now() + 1 + from + i); };
        more(450, 0); o.st.window = 300; o.st.reads.length = 0;
        // Each read of the look finds the conversation 250 longer, so the mark it was given is gone by the next.
        let n = 450; o.st.slowRead = () => { if (moves && o.st.reads.at(-1)?.limit > 20) { setTimeout(() => more(250, n), 0); n += 250; } return 0; };
        await o.b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
        const told = !!(await o.until(() => /was not sent again/.test(document.querySelector('.toasts')?.textContent || ''), null, 4000));
        const asked = o.st.reads.filter(r => r.limit > 20).length;
        is(`${moves ? 'the conversation moves on under the look' : 'the first try is further back than the server reads'}: nothing is sent, it is said, and the look ends`, [1, true, true], [o.st.sent.length, told, asked > 0 && asked < 5]);
      });
    }
  },
  async queue() {
    const item = (over) => ({ project: 'acme-api', session: 'master', key: 'k21', id: '21', source: 'question', state: 'question', n: 1, text: 'Turn off the old routes?', options: [{ key: 'a', text: 'turn them off' }, { key: 'b', text: 'wait a month' }], recommended: 'a', reason: '', since: now() - 600, at: now() - 600, ...over });
    const HEAD = 'Re your ledger item 21: "Turn off the old routes?"\n\n';
    const option = (o) => o.wait(() => o.b.evaluate(() => { const n = [...document.querySelectorAll('.foryou-choices button')].find(x => /turn them off/.test(x.textContent) && x.getAttribute('aria-disabled') !== 'true'); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
    const answer = async (o) => { await option(o); await sleep(1700); await o.press(await option(o)); };
    await scenario('queue', { at: '#/queue', setup: (st) => { st.items = [item({ session: undefined })]; st.lose = (to, n) => n === 1; } }, async (o) => {
      await answer(o);
      await o.wait(() => o.st.sent.length); await sleep(1200);
      is('an answer whose own answer was lost arrived, and the item is still there', [1, 0], [o.st.sent.length, o.st.ledger.length]);
      o.st.failRead = () => true;
      await answer(o); await sleep(1500);
      is('given again while the session cannot be read: nothing is sent, nothing is marked', [1, 0], [o.st.sent.length, o.st.ledger.length]);
      is('...and it is said', true, !!(await o.until(() => /was not sent again/.test(document.querySelector('.toasts')?.textContent || ''), null, 3000)));
      o.st.failRead = () => false;
      await answer(o); await o.wait(() => o.st.ledger.length); await sleep(600);
      is('given again: the session is not told twice, and the item is marked answered', [1, 1], [o.st.sent.length, o.st.ledger.length]);
      // The mod settles the item its head names (ledger.js), so an answer with no head, or in another session, is a silence.
      is('what arrived quotes its item and then says the answer, and went to the master: the item names no session', [['acme-api/master', HEAD + 'a) turn them off']], o.st.sent.map(x => [x.to, x.prompt]));
    });
    await scenario('queue, never left', { at: '#/queue', setup: (st) => { st.items = [item({ session: 'docs-pass' })]; let n = 0; st.refuse = () => ++n === 1; } }, async (o) => {
      await answer(o); await sleep(1500);
      is('an answer that was refused did not arrive', [0, 0], [o.st.sent.length, o.st.ledger.length]);
      await answer(o); await o.wait(() => o.st.ledger.length); await sleep(600);
      is('...and given again it is sent, once, and marked', [1, 1], [o.st.sent.length, o.st.ledger.length]);
      is('...to the session that holds the item', [['acme-api/docs-pass', HEAD + 'a) turn them off', 'docs-pass']], o.st.sent.map((x, i) => [x.to, x.prompt, o.st.ledger[i]?.session]));
    });
  },

  // ── 4. what is done while the list is being read ──────────────────────────
  async list() {
    const followed = task('the first one', { project: 'acme-web', status: 'sent', lead: 'master', question: '', options: [], from: now() - 300 });
    // The list is drawn once its first read is in, and each place is read every ten seconds: the second read is the one
    // held open, and it brings an answer, so that there is something to write down when it ends.
    const reading = async (o) => {
      await openRail(o); await sleep(1200);
      o.d.say('acme-web/master', 'assistant', 'the first one is done');
      const had = o.st.reads.filter(r => r.to === 'acme-web/master').length;
      o.st.slowRead = (to) => (to === 'acme-web/master' ? 5000 : 0);
      return !!(await o.wait(() => o.st.reads.filter(r => r.to === 'acme-web/master').length > had, 15000));
    };
    const read = async (o) => { const v = await o.wait(async () => (await o.one('the first one'))?.replies.length, 12000); await sleep(400); return !!v; };
    await scenario('list, a place', { keep: { ...RAIL, 'gf.tasks': [followed, task('check the invoice export')] } }, async (o) => {
      const open = await reading(o);
      await o.press(await chip(o, 'check the invoice', 'acme-api'));
      await o.wait(() => o.st.sent.length); await sleep(500);
      is('a place given while the list is being read', [true, 'sent', 0], [open, (await o.one('check the invoice export'))?.status, (await o.one('the first one'))?.replies.length]);
      await read(o);
      is('...is kept when the read ends', 'sent', (await o.one('check the invoice export'))?.status);
      await sleep(1200);
      await o.press(await chip(o, 'check the invoice', 'acme-api')); await sleep(1500);
      is('...so there is nothing left to tap, and it was sent once', 1, o.to('acme-api/master').length);
    });
    await scenario('list, a new one', { at: '#/p/acme-api', keep: { ...RAIL, 'gfw.asOpen': '1', 'gf.tasks': [followed, task('an old one', { status: 'sent', project: 'toolbox', question: '', options: [] })] }, size: [1500, 850] }, async (o) => {
      const open = await reading(o);
      await o.type('.console input', 'one more thing');
      await o.b.evaluate(() => document.querySelector('.console form button[type=submit]')?.click());
      await o.b.evaluate(() => [...document.querySelectorAll('.rail .tk')].find(x => x.textContent.includes('an old one'))?.querySelector('.tk-ok')?.click());
      await o.wait(async () => (await o.kept()).some(x => x.text === 'one more thing'), 3000);
      is('a request made while the list is being read is on it, and one ticked off is not', [true, true, null], [open, (await o.kept()).some(x => x.text === 'one more thing'), await o.one('an old one')]);
      await read(o);
      is('...and so it is when the read ends', [true, null], [(await o.kept()).some(x => x.text === 'one more thing'), await o.one('an old one')]);
      is('...with what the read brought', ['the first one is done'], ((await o.one('the first one'))?.replies || []).map(r => r.text));
    });
  },

  // ── 5. whose answer it was ────────────────────────────────────────────────
  async filed() {
    const first = task('the first one', { project: 'acme-api', status: 'sent', lead: 'master', question: '', options: [], from: now() - 600 });
    await scenario('filed', { keep: { ...RAIL, 'gf.tasks': [first, task('check the invoice export')] }, setup: (st, d) => { d.say('acme-api/master', 'user', 'the first one', now() - 600); d.say('acme-api/master', 'assistant', 'the first is done', now() - 500); st.lose = (to, n) => n === 1; } }, async (o) => {
      await openRail(o);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => (await o.one('check the invoice export'))?.status === 'failed');
      o.d.say('acme-api/master', 'assistant', 'the export is right', now() + 1);
      await o.wait(async () => (await o.one('the first one'))?.replies.some(r => r.text === 'the export is right'), 13000);
      await sleep(1500);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(async () => (await o.one('check the invoice export'))?.replies.length, 13000);
      await sleep(400);
      is('an answer given before the second tap is under the request it answers', ['the export is right'], ((await o.one('check the invoice export'))?.replies || []).map(r => r.text));
      is('...and the request before it keeps its own, and no more', ['the first is done'], ((await o.one('the first one'))?.replies || []).map(r => r.text));
    });
    await scenario('filed, calm', { keep: { ...RAIL, 'gf.tasks': [first, task('check the invoice export')] } }, async (o) => {
      await openRail(o);
      await give(o, 'check the invoice', 'acme-api');
      await o.wait(() => o.st.sent.length); await sleep(1100);
      o.st.convo['acme-api/master'].push({ ts: now(), role: 'assistant', text: 'opening the export', progress: true });
      o.d.say('acme-api/master', 'assistant', 'the export is right');
      await o.wait(async () => (await o.one('check the invoice export'))?.replies.length, 13000);
      is('one sent once, calmly, gets its own answer, and not what was said on the way to it', [['the export is right'], []], [((await o.one('check the invoice export'))?.replies || []).map(r => r.text), ((await o.one('the first one'))?.replies || []).map(r => r.text)]);
    });
  },

  // ── 6. the answered ones taken away ───────────────────────────────────────
  // The list is the device's, and the app may be open in two windows of it: this one drew it a moment ago, and the
  // other has just filed an answer.
  async clear() {
    const done = (id, project) => task(id, { project, status: 'replied', lead: 'master', question: '', options: [], from: now() - 600, replies: [{ ts: now() - 500, text: `${id} is done` }] });
    await scenario('clear', { keep: { ...RAIL, 'gf.tasks': [done('one', 'acme-api'), done('two', 'acme-web'), task('three', { project: 'toolbox', status: 'sent', lead: 'master', question: '', options: [], from: now() - 600 })] },
      setup: (st, d) => { for (const [t, p] of [['one', 'acme-api'], ['two', 'acme-web']]) d.say(`${p}/master`, 'assistant', `${t} is done`, now() - 500); } }, async (o) => {
      await openRail(o);
      await o.until(() => !!document.querySelector('.rail-clear')); await sleep(600);
      // In one breath: the other window files the answer, and the finger is already down here.
      const drawn = await o.b.evaluate(() => {
        const seen = [...document.querySelectorAll('.rail .tk.c-green .tk-title')].map(n => n.textContent).sort();
        const l = JSON.parse(localStorage.getItem('gf.tasks'));
        for (const x of l) if (x.id === 'three') { x.status = 'replied'; x.replies = [{ ts: Math.floor(Date.now() / 1000), text: 'three is done' }]; }
        localStorage.setItem('gf.tasks', JSON.stringify(l));
        document.querySelector('.rail-clear').click();
        return seen;
      });
      await sleep(400);
      is('the answered ones on the screen', ['one', 'two'], drawn);
      is('taking them away leaves the one answered at that moment, which nobody has read', ['three'], (await o.kept()).map(x => x.id));
    });
  },

  // ── 7. when the page may move ─────────────────────────────────────────────
  async follow() {
    const starts = (o, name, status = 'working') => { o.st.cards['acme-api'].find(c => c.name === name).status = status; };
    const ask = async (o, words) => { await o.until(() => !!document.querySelector('.console input')); await o.type('.console input', words); await o.b.evaluate(() => document.querySelector('.console form button[type=submit]')?.click()); await o.wait(() => o.st.sent.length); await o.b.evaluate(() => document.activeElement?.blur()); await sleep(3500); };
    const DESK = { size: [1300, 850], keep: { 'gfw.target': JSON.stringify('acme-api'), 'gfw.asOpen': '1' } };
    await scenario('follow', { ...DESK, at: '#/activity' }, async (o) => {
      await sleep(4000);
      starts(o, 'api-fix'); await sleep(4500);
      is('nothing was asked: a session that starts to work does not take the page away', '#/activity', await o.hash());
      await ask(o, 'open the acme api tests');
      // No page and no words name a project here, so the list asks; the target is given its request from its page.
      if (!o.st.sent.length) { await o.b.evaluate(() => { location.hash = '#/p/acme-api'; }); await sleep(800); await ask(o, 'and run the acme api tests'); }
      await o.b.evaluate(() => { location.hash = '#/activity'; }); await sleep(3200);
      starts(o, 'docs-pass'); await sleep(4500);
      is('...and one that starts soon after a request is opened, as before', '#/p/acme-api/s/docs-pass', await o.hash());
    });
    // The keys of the request are not a sentence being written: what it starts may start at once.
    await scenario('follow, at once', { ...DESK, at: '#/p/acme-api' }, async (o) => {
      await o.until(() => !!document.querySelector('.console input')); await sleep(3000);
      await o.type('.console input', 'run the tests');
      for (const type of ['keyDown', 'keyUp']) await o.b.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
      await o.wait(() => o.st.sent.length);
      starts(o, 'api-fix'); await sleep(3500);
      is('a session that starts at once after a request typed with its Enter is opened', '#/p/acme-api/s/api-fix', await o.hash());
    });
    await scenario('follow, a terminal', { ...DESK, at: '#/p/acme-api' }, async (o) => {
      await ask(o, 'run the tests');
      await o.b.evaluate(() => { location.hash = '#/activity'; const d = document.createElement('div'); d.className = 'xterm'; d.innerHTML = '<textarea></textarea>'; document.body.append(d); d.firstChild.focus(); });
      await sleep(3200);
      starts(o, 'api-fix'); await sleep(4500);
      is('a terminal has the keyboard: the page stays', '#/activity', await o.hash());
    });
    await scenario('follow, busy', { ...DESK, at: '#/p/acme-api' }, async (o) => {
      await ask(o, 'run the tests');
      is('the request went', 1, o.st.sent.length);
      // Words in a box, and the hand resting: nothing pressed for longer than a pause between two words.
      await o.b.evaluate(() => { location.hash = '#/p/acme-web/s/checkout'; });
      await o.until(() => !!document.querySelector('.composer textarea')); await sleep(3200);
      await o.type('.composer textarea', 'half a sentence, and then');
      await sleep(3000);
      starts(o, 'api-fix'); await sleep(4500);
      is('a sentence is being written: the page stays', '#/p/acme-web/s/checkout', await o.hash());
      is('...with its words', 'half a sentence, and then', await o.b.evaluate(() => document.querySelector('.composer textarea')?.value));
    });
    await scenario('follow, a question', { ...DESK, size: [1500, 850], keep: { ...DESK.keep, ...RAIL, 'gf.tasks': [task('check the invoice export')] }, at: '#/p/acme-api', setup: (st) => { st.prompts['acme-web/checkout'] = { kind: 'permission', fingerprint: 'f1', title: 'Bash command', text: 'npm test', ask: 'Do you want to proceed?', options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }] }; } }, async (o) => {
      await ask(o, 'run the tests');
      await o.b.evaluate(() => { location.hash = '#/p/acme-web/s/checkout'; });
      const up = await o.until(() => !!document.querySelector('.scrim [role=dialog]')); await sleep(3200);
      starts(o, 'docs-pass'); await sleep(4500);
      is('a question waits for an answer: the page stays under it', [true, '#/p/acme-web/s/checkout'], [!!up, await o.hash()]);
      await o.b.evaluate(() => document.querySelector('.scrim .x')?.click()); await sleep(600);
      starts(o, 'api-fix'); await sleep(4500);
      is('...and with its sheet closed and the question still there', [true, '#/p/acme-web/s/checkout'], [await o.b.evaluate(() => !document.querySelector('.scrim') && !!document.querySelector('.request-return')), await o.hash()]);
      // A request given its place from the list beside it goes, and does not take the question away either.
      await give(o, 'check the invoice', 'acme-api'); await o.wait(() => o.st.sent.length > 1); await sleep(700);
      is('...a request given its place there is sent, once, and the page stays', [2, '#/p/acme-web/s/checkout'], [o.st.sent.length, await o.hash()]);
    });
    await scenario('follow, late', { ...DESK, at: '#/p/acme-api' }, async (o) => {
      await ask(o, 'run the tests');
      await o.b.evaluate(() => { location.hash = '#/activity'; }); await sleep(3200);
      await o.b.evaluate(() => { const n = Date.now.bind(Date); Date.now = () => n() + 16 * 60e3; }); await sleep(300);
      starts(o, 'api-fix'); await sleep(4500);
      is('sixteen minutes after the last request, the page stays', '#/activity', await o.hash());
    });
  },

  // ── 8. a session tapped from a panel ──────────────────────────────────────
  async panels() {
    const list = [task('the first one', { project: 'acme-web', session: 'checkout', status: 'sent', question: '', options: [] })];
    const open = { 'gfw.target': JSON.stringify('acme-api'), 'gf.tasks': list };
    // What a tap in the middle of the page would land on: the page, or what is drawn over it.
    const front = (o) => o.b.evaluate(() => { const n = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return n?.closest('.assistant') ? 'the assistant' : n?.closest('.rail') ? 'the requests' : n?.closest('.main') ? 'the page' : 'nothing'; });
    // Waited for, with a limit, and what is said is the reading that ended the wait. Asked again after it, the same page
    // said "nothing": its change of screen had begun in between, and until that is drawn a page has nothing in front.
    const lands = async (o, hash) => { let saw; await o.wait(async () => { saw = [await o.hash(), await front(o)]; return saw[0] === hash && saw[1] === 'the page'; }, 6000); return saw; };
    await scenario('panels, a phone', { keep: { ...open, 'gfw.asOpen': '1' } }, async (o) => {
      await o.tap('.assistant .buoy', 'api-fix');
      is('a phone: a session tapped in the assistant is what is in front', ['#/p/acme-api/s/api-fix', 'the page'], await lands(o, '#/p/acme-api/s/api-fix'));
    });
    await scenario('panels, the requests on a phone', { keep: { ...open, 'gfw.rail': '1' } }, async (o) => {
      await o.tap('.rail .tk-place');
      is('...and so is one tapped in the requests', ['#/p/acme-web/s/checkout', 'the page'], await lands(o, '#/p/acme-web/s/checkout'));
    });
    await scenario('panels, already there', { at: '#/p/acme-api/s/api-fix', keep: { ...open, 'gfw.asOpen': '1' } }, async (o) => {
      await o.tap('.assistant .buoy', 'api-fix');
      is('...and one that was already the page behind it', ['#/p/acme-api/s/api-fix', 'the page'], await lands(o, '#/p/acme-api/s/api-fix'));
    });
    await scenario('panels, in words', { at: '#/activity', keep: { ...open, 'gfw.asOpen': '1' } }, async (o) => {
      await o.until(() => !!document.querySelector('.console input')); await sleep(600);
      await o.type('.console input', 'open session checkout');
      await o.b.evaluate(() => document.querySelector('.console form button[type=submit]')?.click());
      is('...and one asked for in words, "open session checkout"', ['#/p/acme-web/s/checkout', 'the page'], await lands(o, '#/p/acme-web/s/checkout'));
    });
    await scenario('panels, a phone, a request', { at: '#/p/acme-api', keep: { ...open, 'gfw.asOpen': '1' } }, async (o) => {
      await o.until(() => !!document.querySelector('.console input'));
      await o.type('.console input', 'run the tests');
      await o.b.evaluate(() => document.querySelector('.console form button[type=submit]')?.click());
      await o.wait(() => o.st.sent.length); await sleep(900);
      is('a request made in the assistant leaves it up: the talk goes on', 'the assistant', await o.wait(async () => { const f = await front(o); return f !== 'nothing' && f; }));
    });
    await scenario('panels, a desk', { size: [1500, 850], keep: { ...open, 'gfw.asOpen': '1', 'gfw.rail': '1' } }, async (o) => {
      await o.tap('.assistant .buoy', 'api-fix'); await sleep(700);
      await o.tap('.rail .tk-place'); await sleep(700);
      is('a desk: they are columns, and stay', ['#/p/acme-web/s/checkout', true, true], [await o.hash(), ...(await o.b.evaluate(() => [!!document.querySelector('.assistant'), !!document.querySelector('.rail')]))]);
    });
  },

  // ── 9. Voice mode's turn ──────────────────────────────────────────────────
  async voice() {
    const talk = (st, d) => { for (let i = 0; i < 4; i++) d.say('acme-api/docs-pass', i % 2 ? 'assistant' : 'user', `earlier ${i}`, now() - 900 + i * 60); };
    const mode = async (o) => {
      await o.until(() => document.querySelectorAll('.chat .msg').length > 2);
      await o.b.evaluate(() => document.querySelector('.session [aria-haspopup="menu"], .session .more-btn, .session .menu-wrap .btn')?.click()); await sleep(400);
      if (!await o.until(() => !!document.querySelector('.voice-mode'), null, 3000)) return false;
      await o.tap('.voice-mode');
      return !!(await o.until(() => window.__mics > 0 && !!document.querySelector('.speak-state')));
    };
    const speak = async (o, ms) => { await o.b.evaluate(() => window.__voice(true)); await sleep(ms); await o.b.evaluate(() => window.__voice(false)); };
    for (const [pause, name] of [['manual', '"until I tap I\'m done" chosen'], ['normal', 'a short pause chosen']]) {
      await scenario(`voice, ${pause}`, { at: '#/p/acme-api/s/docs-pass', keep: { 'gfw.pause': JSON.stringify(pause) }, setup: talk }, async (o) => {
        is(`${name}: Voice mode listens`, true, await mode(o));
        await speak(o, 1500); await sleep(1500); await speak(o, 1000);
        const early = o.st.sent.length;
        const t0 = Date.now(); await o.wait(() => o.st.sent.length, 9000);
        const took = (Date.now() - t0) / 1000;
        is('...a pause between two words does not end the turn, and a longer one sends it, once', [0, ['(spoken) check the tests']], [early, o.st.sent.map(x => x.prompt)]);
        is(`...after ${pause === 'manual' ? 'the long pause, 4.5 s' : 'the short one, 2.5 s'}`, true, pause === 'manual' ? (took > 4 && took < 7) || took : (took > 2 && took < 4.4) || took);
        if (pause === 'manual') return;
        // The session reads as ready with only a note of it on the page: the answer is a read behind.
        const waits = () => o.until(() => /waiting/i.test(document.querySelector('.speak-state [role=status]')?.textContent || ''), null, 4000);
        const w0 = !!(await waits());
        o.st.convo['acme-api/docs-pass'].push({ ts: now() + 1, role: 'assistant', text: 'opening the tests', progress: true });
        await o.until(() => document.querySelector('.chat')?.textContent.includes('opening the tests')); await sleep(1200);
        const w1 = !!(await waits());
        o.d.say('acme-api/docs-pass', 'assistant', 'the tests are right', now() + 2);
        const read = !!(await o.until(() => !/waiting/i.test(document.querySelector('.speak-state [role=status]')?.textContent || ''), null, 8000));
        is('...and what is said on the way is not read aloud as the answer: it waits, and reads the answer', [true, true, true], [w0, w1, read]);
      });
    }
    // The assistant has the button, and waits for it.
    await scenario('voice, the assistant', { at: '#/p/acme-api', size: [1300, 850], keep: { 'gfw.pause': JSON.stringify('manual'), 'gfw.asOpen': '1' } }, async (o) => {
      await o.until(() => { const n = document.querySelector('.console .mic'); return n && !n.disabled; }); await sleep(800);
      await o.tap('.console .mic'); await o.until(() => window.__mics > 0);
      await speak(o, 1500); await sleep(7000);
      const before = o.st.sent.length;
      await o.tap('.console .mic.on'); await o.wait(() => o.st.sent.length);
      is('the assistant still waits for the tap, however long the pause, and sends then', [0, 1], [before, o.st.sent.length]);
    });
  },
};

try {
  for (const f of Object.values(RUN)) await f();
  const mine = PLANNED.filter(([n]) => !ONLY.length || ONLY.includes(n.split(',')[0]) || ONLY.includes(n.replace(/, /g, '-').replace(/ /g, '_')));
  if (!mine.length) throw new Error(`--only ${ONLY.join(',')} names no scenario`);
  browser = await launch({ width: 390, height: 844, scale: 1, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'] });
  const rows = mine.map(() => []);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, mine.length) }, async () => { while (next < mine.length) { const i = next++; await rowsOf.run(rows[i], () => play(...mine[i])); } }));
  for (const r of rows.flat()) console.log(r);
  await browser.close();
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { console.log('#SKIP' + US + 'a request reaches a session once' + US + 'no chrome to look in'); process.exit(0); }
  if (browser) await browser.close();
  console.error(String((e && e.stack) || e)); process.exit(1);
}
process.exit(0);
