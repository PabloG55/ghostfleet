// A TAP NOBODY AIMED NEVER ANSWERS A GHOST'S CARD EITHER (web/ui/ghosts.jsx HoldCard and AskCard, over
// web/ui/ui.jsx useStill), in a headless Chrome at 390x844 with touch and at 1280x800 with a mouse.
//
// WHAT IT IS FOR. A held call and a question stand IN the ghost's chat, so what puts their answer under a
// finger is not only a new request: a line that lands under the card pushes it up, and the tap meant for
// the text above lands on "Allow once". asks-wait-check.mjs is the same fault in the sheets, and this has
// its two hands: one that taps on without stopping (45 presses, 65 ms apart, on one spot) and one tap
// aimed at what was there before the card moved.
//   - a held call that arrives under the taps; two in a row, the first answered by them;
//   - a held call pushed up by a new line, by a line that grows (an image that loads) and by a second
//     held call, with the tap on the spot where its Allow once has just come to stand;
//   - a question's choices, Show the browser and Not now, Skip and Send: the same;
//   - and the other direction: after a pause one tap gives one answer; the owner's own scroll, and a line
//     that moves nothing, start no wait; Enter in the box sends what was typed into it at once.
//
// THE CARD'S STATE IS READ IN EVERY FRAME, before that frame's own work, so what is read is what the last
// one showed: a card that was drawn in a new place and still took a tap is a row, whatever came after it.
//
// The demo has no server for a ghost's answers, so web/api.js is served with one line more, which hands
// them to this page's stub. Everything else is the client as built.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (ghost-<hold|question>-<width>-<waiting|ready>.png), if anywhere. ONLY_W=390: one width.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));

const TAPS = 45, EVERY_MS = 65;
const PAUSED_MS = 600;            // a gap this long between two presses is a finger that paused
const JAM_MS = 150;               // how late the first frame comes in the rows that time a wait
const LATE_MS = 1300;             // and a tap this long after a move is late enough to be a deliberate one
const API = path.join(WEB, 'api.js');
const VERB = 'export async function ghostVerb(verb, body, assertion = null) {';
const api = fs.readFileSync(API, 'utf8');
if (api.split(VERB).length !== 2) { console.error('ghost-wait-check: web/api.js has no ghostVerb where this expects it'); process.exit(1); }

const T0 = 1787354400;
const TALK = ['Good morning. What needs me today?', 'The supplier invoice is due Friday. It matches the quote.', 'Pay it on Thursday, then.', 'I will. The head count for Saturday is still open.',
  'It is 40.', 'Written down. I am sending it to the venue now.', 'And the weekly summary?', 'It is drafted, with three things done and one waiting on you.', 'Send it.', 'On it. I will say so here when it is out.']
  .map((text, i) => ({ ts: T0 + i * 30, role: i % 2 ? 'assistant' : 'user', text }));
const hold = (id, at, host) => ({ id, at, state: null, ran: false, acts: [{ kind: 'http', method: 'POST', host, path: '/v1/invoices', reasons: ['send'] }] });
const H1 = hold('h1', T0 + 600, 'acme-api.example'), H2 = hold('h2', T0 + 700, 'acme-web.example');
const ask = (id, extra = {}) => ({ id, at: T0 + 600, q: 'Which day should the summary go out?', ...extra });
const PICK = ask('pick', { choices: ['Monday', 'Friday'] });
const SHOW = ask('show', { q: 'The venue asks for a code. Shall I show you the page?', browser: true, choices: ['Show the browser'] });
const TYPE = ask('type', { q: 'What is the address of the status page?' });
const LINE = { ts: T0 + 660, role: 'assistant', text: 'The venue answered: Saturday is confirmed for 40 people. They ask whether two of them need a chair without arms, and I have told them I will ask you.' };
// A reply to the second message, in the words the composer sends one in (web/ui/reply.js withReply).
const QUOTING = { ts: T0 + 255, role: 'user', text: `Replying to your message: "${TALK[1].text}"\n\nIs that one paid?` };

const install = () => {
  const real = window.fetch.bind(window);
  const S = window.__ghost = { holds: [], asks: [], messages: [], next: {}, sent: [], presses: [], frames: [], steps: [], jam: 0 };
  try { Object.assign(S, JSON.parse(sessionStorage.getItem('ghost.stub') || '{}')); } catch {}
  S.verb = async (verb, body) => {
    await new Promise(r => setTimeout(r, 30));
    if (verb === 'hold-answer') {
      S.sent.push(`${body.id}=${body.answer}`);
      const h = S.holds.find(x => x.id === body.id); h.state = body.answer;
      if (S.next[h.id]) { const n = S.next[h.id]; delete S.next[h.id]; S.holds.push(n); }
      return { ok: true, hold: { ...h } };
    }
    if (verb === 'ask-answer') {
      S.sent.push(`${body.id}=${body.skip ? 'skip' : body.text}`);
      const x = S.asks.find(y => y.id === body.id); x.answered = body.skip ? { kind: 'skip' } : { kind: 'text', text: body.text };
      return { ok: true, ask: { ...x } };
    }
    return { ok: true };
  };
  window.fetch = async (url, opts) => {
    const u = String(url);
    const json = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    if (/fixtures\/ghosts\.json/.test(u)) {
      const j = await (await real(url, opts)).json(), g = j.ghosts[0];
      Object.assign(g, { status: 'ready', holds: S.holds, asks: S.asks }); g.card.status = 'ready';
      S.readAt = performance.now();
      return json(j);
    }
    if (/fixtures\/session-ghosts-steady-heron\.json/.test(u)) return json({ project: 'ghosts', session: 'steady-heron', agent: 'claude', status: 'ready', total: S.messages.length, messages: S.messages });
    return real(url, opts);
  };
  addEventListener('pointerdown', () => S.presses.push(performance.now()), true);
  S.live = (n) => !n.disabled && n.getAttribute('aria-disabled') !== 'true';
  S.row = (id) => document.querySelector(`.ghost-chat .chat [data-k="hold-${id}"], .ghost-chat .chat [data-k="ask-${id}"]`);
  // The buttons that answer, and not Send while its box is empty: that one is off whatever the wait says.
  S.buttons = (id) => [...(S.row(id)?.querySelectorAll('.ghost-choices button, .ghost-ask-row button') || [])].filter(n => !n.disabled);
  // `y` as laid out: a row that eases in is drawn a few px from its place.
  S.at = (id) => { const n = S.buttons(id)[0], box = document.querySelector('.ghost-chat .chat'); if (!n) return null; let y = 0; for (let e = n; e && e !== box; e = e.offsetParent) y += e.offsetTop; return y - box.scrollTop; };
  // HOW LONG IT WAITED IS TIMED FROM THE CHANGE AND NOT FROM A FRAME. The hook counts from the commit that
  // draws the card or the scroll that moves it, and the first frame after either can be late: 70 ms late,
  // a wait of 1500 ms read 1435, and a slow runner reported it as too short. So each card's place and
  // state are noted as they change: when a row is put in the page and when the chat's scroll is set, both
  // before the hook hears of it, so this never reads less than it waited; and when its answers change.
  //   `jam` holds the first frame after the next change back that many ms, so that the rows that time a
  // wait are always asked it with a late one.
  const cards = () => [...document.querySelectorAll('.ghost-chat .chat [data-k^="hold-"], .ghost-chat .chat [data-k^="ask-"]')].map(r => r.dataset.k.replace(/^(hold|ask)-/, ''));
  const noted = {};
  const note = () => {
    for (const id of cards()) {
      const bs = S.buttons(id), was = noted[id]; if (!bs.length) continue;
      const now = { id, t: performance.now(), y: S.at(id), live: bs.filter(S.live).length };
      if (was && was.y === now.y && was.live === now.live) continue;
      noted[id] = now; S.steps.push(now);
      if (S.jam && (!was || Math.abs(was.y - now.y) > 20)) { const ms = S.jam; S.jam = 0; queueMicrotask(() => { while (performance.now() - now.t < ms); }); }
    }
  };
  const put = Node.prototype.insertBefore, top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Node.prototype.insertBefore = function (n, r) { const o = put.call(this, n, r); if (n.dataset?.k && n.isConnected) note(); return o; };
  Object.defineProperty(Element.prototype, 'scrollTop', { ...top, set(v) { top.set.call(this, v); if (this.matches('.ghost-chat .chat')) note(); } });
  new MutationObserver(note).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] });
  // From the first of them that `from` picks, to the answers being ready after they were not.
  S.waited = (id, from) => {
    const all = S.steps.filter(s => s.id === id), at = all.findIndex(from), off = at < 0 ? -1 : all.findIndex((s, i) => i >= at && !s.live), on = off < 0 ? null : all.find((s, i) => i > off && s.live);
    return on ? Math.round(on.t - all[at].t) : null;
  };
  const frame = () => {
    const t = performance.now();
    for (const r of document.querySelectorAll('.ghost-chat .chat [data-k^="hold-"], .ghost-chat .chat [data-k^="ask-"]')) {
      const id = r.dataset.k.replace(/^(hold|ask)-/, ''), bs = S.buttons(id);
      if (bs.length) S.frames.push({ id, t, y: S.at(id), live: bs.filter(S.live).length });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

const srv = await serveDir(WEB);
let b = null;
try {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]].filter(x => !process.env.ONLY_W || String(x[0]) === process.env.ONLY_W)) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile: touch }));
    if (touch) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
    const errors = [];
    b.onEvent((m, p) => {
      if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]);
      if (m === 'Fetch.requestPaused') b.call('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }],
        body: Buffer.from(api.replace(VERB, `${VERB}\n  if (window.__ghost) return window.__ghost.verb(verb, body);`)).toString('base64') }).catch(() => {});
    });
    // Past the app's own service worker, which would answer for api.js out of its cache.
    await b.call('Network.enable'); await b.call('Network.setBypassServiceWorker', { bypass: true });
    await b.call('Fetch.enable', { patterns: [{ urlPattern: '*/api.js' }] });
    const until = async (fn, ...a) => { for (let i = 0; i < 160; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(50); } return null; };
    const settled = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // A clean page each time, in English, past the lock, on the ghost's chat.
    let page = 0;
    const load = async (stub) => {
      if (!page) { await b.call('Page.navigate', { url: `${srv.base}/?0` }); await until(() => document.readyState === 'complete'); }
      await b.evaluate((s) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); sessionStorage.setItem('ghost.stub', s); return true; }, JSON.stringify({ messages: TALK, ...stub }));
      page++;
      await b.call('Page.navigate', { url: `${srv.base}/?${page}#/ghosts/steady-heron` });
      await until((n, l) => { if (location.search !== `?${n}`) return false; const x = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); x?.click(); return !!x; }, page, en['lock.bypass']);
      await until((n) => document.querySelectorAll('.ghost-chat .chat .msg').length >= n, TALK.length);
      await settled();
    };
    const tap = async (p) => {
      if (touch) {
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    // What the machine says from now on. The chat is made to ask again at once, as when it is come back
    // to; the list of ghosts, which carries the cards, asks when its own 4 s are up.
    const set = (k, v) => b.evaluate((x, y) => { __ghost[x] = y; dispatchEvent(new Event('focus')); return true; }, k, v);
    // The list is about to ask, so what is set now comes about a second into the taps.
    const nearly = () => until(() => performance.now() - __ghost.readAt > 3100);
    const sent = () => b.evaluate(() => __ghost.sent.slice());
    const ready = (id) => until((i) => { const n = __ghost.buttons(i); return n.length > 0 && n.every(__ghost.live); }, id);
    // The middle of one of a card's buttons as laid out now, by its words or the first.
    const spot = (id, label = '') => b.evaluate((i, l) => { const n = __ghost.buttons(i).find(x => !l || x.textContent.trim() === l), r = n?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }, id, label);
    const deliberate = async (id, label = '') => {
      if (!await b.evaluate((i) => __ghost.buttons(i).length, id)) return 'already answered';
      if (!await ready(id)) return `never ready: ${await b.evaluate((i) => `${__ghost.buttons(i).length} answers, ${__ghost.buttons(i).filter(__ghost.live).length} ready, at ${location.hash || '#/'}`, id)}`;
      await settled();
      const p = await spot(id, label);
      if (!p) return 'no answer to press';
      const was = (await sent()).length;
      await tap(p); await sleep(400);
      return (await sent()).slice(was);
    };
    const drum = async (p, id, { aimed = false } = {}) => {
      await b.evaluate(() => { __ghost.presses.length = 0; __ghost.frames.length = 0; return true; });
      for (let i = 0; i < TAPS; i++) { const t0 = Date.now(); await tap(p); await sleep(Math.max(0, EVERY_MS - (Date.now() - t0))); }
      return b.evaluate((max, first, i) => {
        const came = __ghost.frames.find(f => f.id === i)?.t || 0;
        return __ghost.presses.every((t, k) => { const from = Math.max(__ghost.presses[k - 1] || 0, came <= t ? came : 0); return (first && !k) || !from || t - from < max; });
      }, PAUSED_MS, aimed, id);
    };
    const steady = async (go) => { for (let i = 0; i < 3; i++) { const r = await go(); if (r) return r; } return { answered: 'three runs, and a press in each came late enough to be a deliberate one' }; };
    // The first frame that showed `id`, and how many of its answers took a tap in it.
    const came = (id) => b.evaluate((i) => __ghost.frames.find(f => f.id === i)?.live ?? 'never drawn', id);
    // Has `change` happen, waits for the card to stand elsewhere, and reads the first frame that showed it
    // there: the most answers that took a tap in any frame of the next 300 ms.
    const moved = async (id, change) => {
      await b.evaluate((i) => { __ghost.frames.length = 0; __ghost.from = __ghost.at(i); return true; }, id);
      await change();
      const at = await until((i) => { const f = __ghost.frames.find(x => x.id === i && Math.abs(x.y - __ghost.from) > 20); return f ? { t: f.t } : null; }, id);
      return at && { at: at.t, live: () => b.evaluate((i, t) => Math.max(...__ghost.frames.filter(f => f.id === i && f.t >= t && f.t < t + 300).map(f => f.live)), id, at.t),
        late: () => b.evaluate((t, max) => __ghost.presses.at(-1) - t > max, at.t, LATE_MS) };
    };
    const shot = async (name) => { if (!shots) return; const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64')); };
    const picture = async (name, id) => {
      if (!shots) return;
      await b.evaluate(() => { __ghost.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
      await settled(); await sleep(150); await shot(`ghost-${name}-${w}-waiting`);
      await b.evaluate(() => { clearInterval(__ghost.keep); return true; });
      await ready(id); await settled(); await shot(`ghost-${name}-${w}-ready`);
    };
    const newLine = () => set('messages', [...TALK, LINE]);

    // ── a held call ──────────────────────────────────────────────────────────────────────────────
    await load({ holds: [H1] }); await ready('h1');
    const allow = await spot('h1');
    await load({ holds: [H1] }); await picture('hold', 'h1');
    {
      const n = `${w}, a held call that arrives under the taps`;
      const r = await steady(async () => {
        await load({}); await nearly();
        await set('holds', [H1]);
        if (!await drum(allow, 'h1')) return null;
        return { came: await came('h1'), answered: await sent(), one: await deliberate('h1') };
      });
      is(`${n}: none of its answers is ready in the first frame it is in`, 0, r.came);
      is(`${n}: ${TAPS} taps where Allow once stands answer nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause allows it, once`, ['h1=once'], r.one);
    }
    {
      const n = `${w}, two held calls in a row`;
      const r = await steady(async () => {
        await load({ holds: [H1], next: { h1: H2 } }); await ready('h1');
        if (!await drum(allow, 'h2', { aimed: true })) return null;
        return { came: await came('h2'), answered: await sent(), one: await deliberate('h2') };
      });
      is(`${n}: the second is not ready in the first frame it is in`, 0, r.came);
      is(`${n}: ${TAPS} taps answer the first and nothing else`, ['h1=once'], r.answered);
      is(`${n}: ...then one tap after a pause allows the second, once`, ['h2=once'], r.one);
    }
    // One tap on the spot where the answer has just come to stand. `before` readies the card.
    const pushed = async (n, stub, id, change, answer, label = '') => {
      const r = await steady(async () => {
        await load(stub); await ready(id);
        const m = await moved(id, change);
        if (!m) return { answered: 'the card did not move' };
        const p = await spot(id, label);
        await tap(p); await sleep(150);
        if (await m.late()) return null;
        return { live: await m.live(), answered: await sent(), one: await deliberate(id, label) };
      });
      is(`${n}: no answer is ready in any frame that shows it in its new place`, 0, r.live);
      is(`${n}: a tap where ${label || 'Allow once'} has just come to stand answers nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause gives that answer, once`, [answer], r.one);
    };
    await pushed(`${w}, a held call pushed by a new line`, { holds: [H1] }, 'h1', newLine, 'h1=once');
    await pushed(`${w}, a held call pushed by a line that grows, as an image that loads makes it`, { holds: [H1], messages: [...TALK, LINE] }, 'h1',
      () => b.evaluate(() => { [...document.querySelectorAll('.ghost-chat .chat .msg .bubble')].at(-1).style.minHeight = '220px'; return true; }), 'h1=once');
    await pushed(`${w}, a held call pushed by a second one`, { holds: [H1] }, 'h1', () => set('holds', [H1, H2]), 'h1=once');
    await pushed(`${w}, a held call moved by a line that goes`, { holds: [H1], messages: [...TALK, LINE] }, 'h1', () => set('messages', TALK), 'h1=once');
    {
      const n = `${w}, how long a held call waits`;
      // Each with its first frame held back (`jam`).
      const jam = () => b.evaluate((ms) => { __ghost.steps.length = 0; __ghost.jam = ms; return __ghost.at('h1'); }, JAM_MS);
      const waited = async (id, y = null) => {
        await until((i, from) => __ghost.waited(i, s => from == null || Math.abs(s.y - from) > 20) != null, id, y);
        return b.evaluate((i, from) => [__ghost.waited(i, s => from == null || Math.abs(s.y - from) > 20), __ghost.jam], id, y);
      };
      const took = (min, max, [ms, unused]) => (unused ? 'no: its first frame was not held back' : ms >= min && ms < max ? 'yes' : `no: ${ms} ms`);
      await load({}); await jam();
      await set('holds', [H1]);
      is(`${n}: 0.7 s when it arrives`, 'yes', took(690, 1300, await waited('h1')));
      const from = await jam();
      await newLine();
      is(`${n}: 1.5 s when it is moved`, 'yes', took(1490, 4000, await waited('h1', from)));
      await set('next', { h1: H2 }); await jam(); await tap(await spot('h1'));
      const next = await waited('h2');
      is(`${n}: and 1.5 s when it comes a moment after another was answered`, 'yes', took(1490, 4000, next));
    }
    {
      // What is under it gets shorter and the browser pulls the chat's end back, with nobody told until
      // the next frame. An answer given in that same instant looks for itself.
      const n = `${w}, a held call moved in the very instant it is answered`;
      await load({ holds: [H1], messages: [...TALK, LINE] });
      await b.evaluate(() => { [...document.querySelectorAll('.ghost-chat .chat .msg .bubble')].at(-1).style.minHeight = '220px'; return true; });
      await sleep(100); await ready('h1');
      is(`${n}: the answer finds it moved, and refuses`, [true, 0, []], await b.evaluate(() => {
        const last = [...document.querySelectorAll('.ghost-chat .chat .msg .bubble')].at(-1), y = __ghost.at('h1');
        last.style.minHeight = '';
        __ghost.buttons('h1')[0].click();
        return new Promise(r => setTimeout(() => r([Math.abs(__ghost.at('h1') - y) > 20, __ghost.buttons('h1').filter(__ghost.live).length, __ghost.sent.slice()]), 120));
      }));
    }
    {
      const n = `${w}, a tap on a quoted message, which takes the chat to where it was said`;
      await load({ holds: [H1], messages: [...TALK.slice(0, 9), QUOTING, ...TALK.slice(9)] }); await ready('h1');
      const quote = await b.evaluate(() => { const q = [...document.querySelectorAll('.ghost-chat .chat .msg.me button')].at(-1), r = q?.getBoundingClientRect(); __ghost.frames.length = 0; return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
      const y = await b.evaluate(() => __ghost.at('h1'));
      if (quote) await tap(quote);
      await sleep(500);
      is(`${n}: the held call went with it, and no answer on it is ready`, [true, 0], await b.evaluate((y0) => [Math.abs(__ghost.at('h1') - y0) > 20, __ghost.buttons('h1').filter(__ghost.live).length], y));
    }
    {
      const n = `${w}, a held call and the owner's own scroll`;
      // With a line under it, so there is room for it to go down and still be on the screen.
      await load({ holds: [H1], messages: [...TALK, LINE] }); await ready('h1');
      const was = await b.evaluate(() => { __ghost.frames.length = 0; return __ghost.at('h1'); });
      const from = { x: w / 2, y: 330 };
      if (touch) {
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
        for (let i = 1; i <= 8; i++) { await b.call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y: from.y + i * 8 }] }); await sleep(16); }
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (let i = 0; i < 4; i++) { await b.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w * 0.6, y: from.y, deltaX: 0, deltaY: -20 }); await sleep(30); }
      await until((y) => Math.abs(__ghost.at('h1') - y) > 20, was); await sleep(250);
      const seen = await b.evaluate((y) => ({ by: Math.round(__ghost.at('h1') - y), least: Math.min(...__ghost.frames.map(f => f.live)) }), was);
      is(`${n}: the card went with it`, 'yes', seen.by > 20 ? 'yes' : `no: ${seen.by} px`);
      is(`${n}: ...and its answers were ready in every frame of it`, 3, seen.least);
      await tap(await spot('h1')); await sleep(300);
      is(`${n}: ...so a tap right after it allows the call, once`, ['h1=once'], await sent());
    }
    {
      // The chat keeps its end where it is, so what grows ABOVE the card moves nothing on the screen.
      const n = `${w}, a line above a held call that grows`;
      await load({ holds: [H1] }); await ready('h1');
      const y = await b.evaluate(() => { __ghost.frames.length = 0; const y0 = __ghost.at('h1'); document.querySelectorAll('.ghost-chat .chat .msg .bubble')[8].style.minHeight = '180px'; return y0; });
      await sleep(400);
      is(`${n}: the card stays where it was and its answers stay ready`, [true, 3], await b.evaluate((y0) => [Math.abs(__ghost.at('h1') - y0) <= 1, Math.min(...__ghost.frames.map(f => f.live))], y));
    }
    {
      const n = `${w}, a held call's Allow once, focused`;
      await load({ holds: [H1] }); await ready('h1');
      const m = await moved('h1', newLine);
      const at = await b.evaluate(() => { const n = __ghost.buttons('h1')[0]; n.focus({ preventScroll: true }); const s = getComputedStyle(n); return [document.activeElement === n, __ghost.live(n), Number(s.opacity) < 1, s.cursor]; });
      const enter = async () => { for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }); };
      await enter(); await sleep(100);
      is(`${n}: while it waits it keeps the focus, is announced as not ready, is dimmed and says so to a mouse`, [true, false, true, 'not-allowed'], m ? at : 'the card did not move');
      is(`${n}: Enter on it does not allow the call`, [], await sent());
      await ready('h1');
      is(`${n}: ready, it is not dimmed`, '1', await b.evaluate(() => { const n = __ghost.buttons('h1')[0]; return n ? getComputedStyle(n).opacity : 'gone'; }));
      await enter(); await sleep(300);
      is(`${n}: ...and Enter allows it, once`, ['h1=once'], await sent());
    }

    // ── a question ───────────────────────────────────────────────────────────────────────────────
    await load({ asks: [PICK] }); await ready('pick');
    const monday = await spot('pick');
    await load({ asks: [PICK] }); await picture('question', 'pick');
    {
      const n = `${w}, a question that arrives under the taps`;
      const r = await steady(async () => {
        await load({}); await nearly();
        await set('asks', [PICK]);
        if (!await drum(monday, 'pick')) return null;
        return { came: await came('pick'), answered: await sent(), one: await deliberate('pick') };
      });
      is(`${n}: none of its answers is ready in the first frame it is in`, 0, r.came);
      is(`${n}: ${TAPS} taps where its first choice stands answer nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause picks it, once`, ['pick=Monday'], r.one);
    }
    await pushed(`${w}, a question pushed by a new line`, { asks: [PICK] }, 'pick', newLine, 'pick=Friday', 'Friday');
    await pushed(`${w}, a question about the browser pushed by a new line`, { asks: [SHOW] }, 'show', newLine, 'show=Show the browser', en['ghosts.ask.browser.show']);
    await pushed(`${w}, a question about the browser pushed by a new line, its other answer`, { asks: [SHOW] }, 'show', newLine, 'show=skip', en['ghosts.ask.browser.later']);
    await pushed(`${w}, a question with a box pushed by a new line`, { asks: [TYPE] }, 'type', newLine, 'type=skip', en['ghosts.intro.skip']);
    {
      const n = `${w}, a question's box`;
      const typeIn = async () => { await b.evaluate(() => { __ghost.row('type').querySelector('input').focus({ preventScroll: true }); return true; }); await b.call('Input.insertText', { text: 'status.example' }); };
      const r = await steady(async () => {
        await load({ asks: [TYPE] }); await ready('type'); await typeIn();
        const m = await moved('type', newLine);
        await tap(await spot('type', en['ghosts.ask.send'])); await sleep(150);
        if (await m.late()) return null;
        return { answered: await sent(), one: await deliberate('type', en['ghosts.ask.send']) };
      });
      is(`${n}: a tap where Send has just come to stand sends nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause sends what was typed, once`, ['type=status.example'], r.one);
      await load({ asks: [TYPE] }); await ready('type'); await typeIn();
      const m = await moved('type', newLine);
      for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
      await sleep(200);
      is(`${n}: Enter in it sends at once, moved or not`, ['type=status.example'], m ? await sent() : 'the card did not move');
    }

    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
