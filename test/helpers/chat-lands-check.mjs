#!/usr/bin/env node
// test/helpers/chat-lands-check.mjs — an open chat converges to the transcript without being
// reopened. In a real browser, at phone size, against a daemon that misbehaves on purpose.
//
//     node test/helpers/chat-lands-check.mjs        # one "name <US> want <US> got" row per check
//
// THE REPORT: an agent's reply sometimes did not appear in the open chat until the owner
// left it and came back. Reopening always showed it, so the data was there and the open view
// was not getting it. The daemon's log for the same evening said why that was possible:
// /api/session usually answered in well under a second but regularly took 8-26 s, slow
// answers clustered, and the phone then drew a burst of 429s — five in one second — from
// its own backlog of polls.
//
// SO THE FAKE DAEMON MISBEHAVES IN EXACTLY THOSE WAYS, one at a time: a transcript read
// that is slow, a slow one overtaken by a fast one, a burst of 429s with a Retry-After, a
// read still in flight when the app goes to the background. Every scenario writes the
// reply into the transcript WHILE the chat is open and asks the screen, not the state,
// whether it arrived. The client is the real one, unmodified, in server mode — the phone app,
// which draws web/ui's session screen, so this is that screen's transcript poll
// (web/ui/transcript.js) being asked. Not fixture mode: the fixture backend would turn every
// non-200 into "offline", so a 429 could not even be expressed there. What it reads is web/fixtures/, so a reader can open the same conversation in
// fixture mode and see what these rows see.
//
// What it cannot be is a phone. The visibility change is simulated (document.hidden and a
// visibilitychange event), which is what an iOS resume delivers to the page — but not the
// part where iOS kills the socket of a request in flight, which this models only as a
// request that answers late with old data. That half is unchecked here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../../lib/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const skipGroup = (what, why) => rows.push('#SKIP' + US + what + US + why);
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

const fx = (f) => JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', f), 'utf8'));
const PROJECT = 'acme-api', SESSION = 'api-fix', OTHER = 'docs-pass';
// The poll's two paces, read from the client's own source so a bound here moves with them.
const PACES = /export const LIVE_MS = (\d+), IDLE_MS = (\d+)/.exec(fs.readFileSync(path.join(WEB, 'ui', 'transcript.js'), 'utf8'));
if (!PACES) throw new Error('web/ui/transcript.js no longer declares LIVE_MS and IDLE_MS where this check reads them');
const LIVE_MS = Number(PACES[1]), IDLE_MS = Number(PACES[2]);
const FIXTURE_TS = 1787340120;   // web/fixtures/session-acme-api-api-fix.json: its last message
const REPLY ='The backoff column is gone and the suite is green on both legs.';
// (The fixture conversation already holds a small table, which md.js FITS to its bubble
// rather than scrolling, so every lookup below takes the last scrolling one.)
// A turn with a table wider than any phone and a code line longer than one: the two things in
// a bubble that scroll sideways in a box of their own (web/md.js), and so the two things a
// rebuilt message list throws back to the left edge.
const WIDE = [
  'Retry budget per endpoint, after the change:',
  '',
  '| endpoint | attempts before | attempts after | backoff before | backoff after | p99 before | p99 after |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| acme-api /v1/charges | 5 unbounded | 3 bounded | linear 200ms | exponential 100ms-3.2s | 4120 ms | 1310 ms |',
  '| acme-api /v1/refunds | 5 unbounded | 3 bounded | linear 200ms | exponential 100ms-3.2s | 3980 ms | 1270 ms |',
  '| billing-svc /invoices | 8 unbounded | 4 bounded | none | exponential 250ms-8s | 9050 ms | 2210 ms |',
  '',
  '```',
  'retry(fn, { attempts: 3, base: 100, cap: 3200, jitter: "full", on: [502, 503, 504], budget: "acme-api.charges", report: "billing-svc" })',
  '```',
].join('\n');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// ── the fake fleet-serve ────────────────────────────────────────────────────
// /api/session takes its SNAPSHOT when the request arrives and answers after `delay` — the
// shape of the real one, which runs fleet-read at the start and replies when it finishes. That
// is what makes a slow answer a STALE one: it says what the transcript held when it was asked.
async function fakeDaemon() {
  const st = {
    convo: { [SESSION]: fx(`session-${PROJECT}-${SESSION}.json`).messages.slice(),
             [OTHER]: fx(`session-${PROJECT}-${OTHER}.json`).messages.slice() },
    delay: () => 0,              // (n, session) -> ms, n = this session read's ordinal
    first: null,                 // (n) -> 'fail' | '429' | 'hang' | null: what read n gets instead
    limitedUntil: 0,             // every read before this gets a 429
    log: [],                     // { path, session, at, end, status }
    inflight: 0, maxInflight: 0, reads: 0,
    slowAll: 0,                  // every OTHER read takes this long too: a loaded Mac is slow at all of them
    busy: 0, maxBusy: 0,         // reads of any kind in flight
    older: 0, maxOlder: 0,       // reads of an OLDER page (`before`) in flight
    olderFails: 0,               // how many older-page reads to fail before answering
    holdPane: false,             // typing starts before the fixture's pending request arrives
    answered: false,
    holdGrid: false,              // history scrolls before the session metadata arrives
    cardStatus: null,             // what the session's card says, in place of the fixture's
  };
  // The session's card as the grid and the digest draw it: the fixture's, or `cardStatus`.
  const carded = (cards) => st.cardStatus ? cards.map(c => (c.name === SESSION ? { ...c, status: st.cardStatus } : c)) : cards;
  const json = (res, code, j, extra = {}) => {
    const body = JSON.stringify(j);
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }); res.end(body);
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (!p.startsWith('/api/')) {
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    const row = { path: p, url: req.url, session: u.searchParams.get('session') || '', at: Date.now(), end: 0, status: 0 };
    st.log.push(row);
    const reply = (code, j, extra) => { row.end = Date.now(); row.status = code; json(res, code, j, extra); };
    if (p === '/api/health') return reply(200, { ok: true, version: 'chat-lands-check' });
    if (p === '/api/verb') {
      let body = '';
      req.on('data', c => { body += c; });
      return req.on('end', () => {
        const { tool, args } = JSON.parse(body);
        row.tool = tool; row.args = args;
        if (tool === 'fleet_answer') { st.answered = true; return reply(200, { ok: true }); }
        reply(400, { ok: false, text: 'unexpected verb in transcript check' });
      });
    }
    if (req.method === 'GET' && Date.now() < st.limitedUntil)
      return reply(429, { ok: false, text: 'rate limited' }, { 'Retry-After': String(Math.ceil((st.limitedUntil - Date.now()) / 1000)) });
    if (p === '/api/projects') return reply(200, { ...fx('projects.json'), jarvis_enabled: false });
    if (p === '/api/grid') {
      st.busy++; st.maxBusy = Math.max(st.maxBusy, st.busy);
      const deliver = () => {
        if (res.destroyed) { st.busy--; return; }
        if (st.holdGrid) return setTimeout(deliver, 25);
        st.busy--; const g = fx(`grid-${PROJECT}.json`); reply(200, { ...g, cards: carded(g.cards) });
      };
      return setTimeout(deliver, st.slowAll);
    }
    if (p === '/api/settings') return reply(200, { global_nudge: false, sessions: {} });
    // The two reads the real daemon serves that every screen of the app makes besides these: the
    // digest (every local project's sessions in one read, which the app's own poll takes instead of
    // a grid per project) and the pane (the session's screen, read for the question it may be
    // asking). Slow like the rest, and counted, since a loaded Mac is slow at all of them.
    if (p === '/api/digest' || p === '/api/pane') {
      st.busy++; st.maxBusy = Math.max(st.maxBusy, st.busy);
      const body = p === '/api/pane'
        ? fx(`pane-${PROJECT}-${u.searchParams.get('session') === OTHER ? OTHER : SESSION}.json`)
        : { ok: true, projects: fx('projects.json').projects.map(x => ({ name: x.name,
            sessions: x.name === PROJECT ? carded(fx(`grid-${PROJECT}.json`).cards).map(c => ({ name: c.name, status: c.status, ts: 0, lead: !!c.lead })) : [] })) };
      const deliver = () => {
        if (p === '/api/pane' && st.holdPane) return setTimeout(deliver, 25);
        if (p === '/api/pane' && st.answered) body.prompt = null;
        st.busy--; reply(200, body);
      };
      return setTimeout(deliver, st.slowAll);
    }
    if (p === '/api/session') {
      const ms = st.convo[row.session] || [];
      const before = u.searchParams.get('before');
      const end = before ? Math.max(0, ms.findIndex(m => String(m.ts) === before)) : ms.length;
      const start = Math.max(0, end - 20);
      const body = { session: row.session, total: ms.length, messages: ms.slice(start, end),
                     next_before: start > 0 ? String(ms[start].ts) : null, ...(before ? {} : { queue: [] }) };
      // The contract the real daemon serves: an ETag over the body, and a 304 to a client
      // that already holds it. A client that never sends If-None-Match simply never sees one.
      const tag = '"' + crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16) + '"';
      if (before && st.olderFails > 0) { st.olderFails--; return reply(502, { ok: false, text: 'an older page that failed once' }); }
      if (before) {
        // An older page: a little slow, so two asked together would overlap and be counted.
        st.older++; st.maxOlder = Math.max(st.maxOlder, st.older);
        return setTimeout(() => { st.older--; reply(200, body); }, 400);
      }
      const n = ++st.reads;
      const odd = st.first && st.first(n);
      if (odd === 'fail') return reply(502, { ok: false, text: 'fleet-read --json did not return JSON: (a read that failed once)' });
      if (odd === '429') return reply(429, { ok: false, text: 'rate limited' }, { 'Retry-After': '2' });
      if (odd === 'hang') return;                    // never answers: a socket iOS killed, say
      st.inflight++; st.maxInflight = Math.max(st.maxInflight, st.inflight);
      st.busy++; st.maxBusy = Math.max(st.maxBusy, st.busy);
      let gone = false;
      res.on('close', () => { if (!row.end) { gone = true; st.inflight--; st.busy--; row.end = Date.now(); row.status = -1; } });
      setTimeout(() => {
        if (gone) return;
        st.inflight--; st.busy--;
        if (req.headers['if-none-match'] === tag) { row.end = Date.now(); row.status = 304; res.writeHead(304, { ETag: tag }); return res.end(); }
        reply(200, body, { ETag: tag });
      }, st.delay(n, row.session));
      return;
    }
    return reply(404, { ok: false, text: 'not in the fake' });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { st, base: `http://127.0.0.1:${server.address().port}`, close: () => { try { server.closeAllConnections?.(); server.close(); } catch {} } };
}

// The installed app reopened on the session it was showing: a token this page process minted
// (sessionStorage, which a reload keeps), and the address of the screen, which a reload with a
// live token goes back to (web/src/phone.jsx). Plus a visibility
// switch the scenario can flip — document.hidden and the event, which is what a resume hands
// the page.
const INIT = () => `(() => {
  // The page's clock, moved so the fixture's messages sit a whole number of days old. Their
  // "N d ago" label turns over at 12 h past a day, so on the real clock it ticks once a day,
  // at a time nobody chose, and the row asking "did a poll change the DOM" read that tick as
  // a rebuild. A constant offset, not a frozen clock (which would stop every timer in the
  // client), puts the tick half a day from any run. CHAT_LANDS_AGE_PHASE moves it, in seconds:
  // the red check sets it a few seconds short of the tick.
  {
    const DAY = 86400, ts = ${FIXTURE_TS}, phase = ${+process.env.CHAT_LANDS_AGE_PHASE || 0};
    const D = Date, now = D.now.bind(D);
    const off = ((((ts - now() / 1000) % DAY) + DAY) % DAY + phase) * 1000;
    const Shifted = function (...a) { return a.length ? new D(...a) : new D(now() + off); };
    Shifted.prototype = D.prototype; Shifted.now = () => now() + off; Shifted.parse = D.parse; Shifted.UTC = D.UTC;
    window.Date = Shifted;
  }
  try {
    sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'chat-lands-token', exp: Date.now() / 1000 + 3600 }));
  } catch {}
  // What the chat's status line SAID, whenever it said it: the row reads this, not whatever it
  // happened to sample, so a runner that gets to the row late cannot miss a line that was up and gone.
  window.__said = [];
  window.__pauseTiming = { keyAt: null, openedAt: null };
  for (const type of ['keydown', 'input']) addEventListener(type, e => {
    if (e.target.matches?.('.composer textarea')) window.__pauseTiming.keyAt = performance.now();
  }, true);
  let dialog = null;
  new MutationObserver(() => {
    const l = document.querySelector('.chat .loading'); const x = l && l.textContent;
    if (x && window.__said[window.__said.length - 1] !== x) window.__said.push(x);
    const next = document.querySelector('.session [role=dialog] .ask');
    if (next && next !== dialog) window.__pauseTiming.openedAt = performance.now();
    dialog = next;
  })
    .observe(document, { subtree: true, childList: true, characterData: true });
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
  window.__setHidden = (h) => {
    hidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
    if (!h) { try { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); } catch {} }
  };
})();`;

const until = async (fn, ms) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await fn(); if (v) return v; await sleep(100); } return v; };

// One Chrome and one daemon per scenario, so no scenario can see another's state.
async function scenario(name, run, { desktop = false, wide = false, open = null, history = 0, holdGrid = false, reduce = false } = {}) {
  const d = await fakeDaemon();
  d.st.holdGrid = holdGrid;
  d.st.holdPane = name === 'typing' || !!open;
  // A longer conversation than the fixture's, written BEFORE it: three more pages to scroll up
  // through, each message tall enough that a page fills a screen.
  if (history) {
    const t0 = d.st.convo[SESSION][0].ts - history * 60;
    d.st.convo[SESSION].unshift(...Array.from({ length: history }, (_, i) => ({ ts: t0 + i * 60,
      role: i % 2 ? 'assistant' : 'user',
      text: `earlier ${i + 1}: ${i % 2 ? 'the acme-api retry change, reviewed line by line, with the billing-svc caller checked against it' : 'and the toolbox build?'}` })));
  }
  if (open) open(d.st);
  if (wide) d.st.convo[SESSION].push({ ts: d.st.convo[SESSION][d.st.convo[SESSION].length - 1].ts + 60, role: 'assistant', text: WIDE });
  let b = null;
  try {
    b = desktop ? await launch({ width: 1280, height: 800, scale: 1 })
                : await launch({ width: 390, height: 844, scale: 2, mobile: true });
    if (!desktop) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // CHAT_LANDS_CPU=4: the page runs that many times slower, as it does on a busy runner.
    if (+process.env.CHAT_LANDS_CPU > 1) await b.call('Emulation.setCPUThrottlingRate', { rate: +process.env.CHAT_LANDS_CPU });
    // THE MOTION PREFERENCE IS SET BOTH WAYS, NEVER INHERITED. A macOS runner's Chrome reports
    // reduced motion, so a scenario that left it alone ran there as `arrives-reduced` does: the
    // answer simply there and the ship gone with the turn, which is right for a reader who asked
    // for less motion and read as five failures of the motion this scenario is about. Chrome with
    // --force-prefers-reduced-motion reproduces it row for row (phone-check.mjs's skeleton pulse
    // was bitten the same way).
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INIT() });
    await b.call('Page.navigate', { url: `${d.base}/#/p/${PROJECT}/s/${SESSION}` });
    const chat = () => b.evaluate(() => { const c = document.querySelector('.chat'); return c ? c.textContent : ''; });
    const has = async (s) => (await chat()).includes(s);
    const last = wide ? 'Retry budget per endpoint' : d.st.convo[SESSION][d.st.convo[SESSION].length - 1].text;
    const say = (text) => d.st.convo[SESSION].push({ ts: Math.floor(Date.now() / 1000) + 1000, role: 'assistant', text });
    // An OPEN scenario is about the opening itself: it starts as soon as there is a chat on
    // screen to look at, and decides for itself whether the conversation ever arrives.
    if (open) {
      const shown = await until(() => b.evaluate(() => !!document.querySelector('.chat')), 15000);
      if (!shown) { is(`${name}: the chat screen is drawn`, true, false); return; }
      // CHAT_LANDS_LAG=1500: the row starts late, as it does on a runner that is slow to get to it.
      if (+process.env.CHAT_LANDS_LAG) await sleep(+process.env.CHAT_LANDS_LAG);
      await run({ b, d, st: d.st, has, say, last });
      return;
    }
    const opened = await until(() => has(last), 20000);
    if (!opened) { is(`${name}: the chat opened on the fixture conversation`, true, false); return; }
    await run({ b, d, st: d.st, has, say });
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) throw e;
    is(`${name}: ran`, 'yes', `no: ${String((e && e.message) || e).split('\n')[0]}`);
  } finally {
    if (b) await b.close();
    d.close();
  }
}

// Watches the screen from the moment the reply first shows until `ms` later and says whether
// it was ever missing again — the stale-overwrite question, asked of what was DRAWN.
async function staysFor(has, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (!(await has(REPLY))) return false; await sleep(100); }
  return true;
}

// Cursor movement is a real composer keystroke without changing the draft. Keep it active
// while waiting on a slow transcript; a single inserted sentence followed by 20 s idle is
// a typing pause, and should open the request.
async function keepTyping(b) {
  for (const type of ['rawKeyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
}
const visibleDraft = b => b.evaluate(() => {
  const n = document.querySelector('.composer textarea');
  return [getComputedStyle(n).visibility === 'visible', n.value];
});
async function pauseAndAnswer(b) {
  // CHAT_LANDS_PAUSE_DELAY=2500: inspection starts after the legitimate typing
  // pause has elapsed, as it can after the preceding checks on a slow runner.
  if (+process.env.CHAT_LANDS_PAUSE_DELAY) await sleep(+process.env.CHAT_LANDS_PAUSE_DELAY);
  const opened = await until(() => b.evaluate(() => !!document.querySelector('.session [role=dialog] .ask')), 5000);
  const timing = await b.evaluate(() => window.__pauseTiming);
  // Measure the actual pause in the page. The preceding assertions (or the
  // seam above) may use up some or all of it before this helper starts waiting.
  const paused = timing.keyAt != null && timing.openedAt != null ? timing.openedAt - timing.keyAt : null;
  if (process.env.CHAT_LANDS_DEBUG) console.error('typing pause timing', JSON.stringify({ opened: !!opened, paused, ...timing }));
  if (opened) {
    // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
    await until(() => b.evaluate(() => document.querySelector('.session .ask .opt:last-child').getAttribute('aria-disabled') !== 'true'), 5000);
    await b.evaluate(() => document.querySelector('.session .ask .opt:last-child').click());
    await until(() => b.evaluate(() => !document.querySelector('.session .request-return')), 5000);
  }
  return !!opened && paused != null && paused >= 1800 ? true : { opened: !!opened, paused, ...timing };
}

const SCENARIOS = [
  // ── the control: nothing misbehaves ────────────────────────────────────────────
  // Green on the client that had the bug, and it is here for that: it is what proves the rows
  // below can see a reply land at all, so a red one is the scenario and not the harness.
  ['normal', async ({ st, has, say }) => {
    await sleep(800);
    say(REPLY);
    is('normal: a reply written while the chat is open appears without reopening', true, !!(await until(() => has(REPLY), 9000)));
    // ...and once it has, an idle chat goes on asking — cheaply. A page the client already
    // holds comes back as a 304 with no body, which is the whole poll on a cellular tunnel.
    const t0 = Date.now();
    await sleep(7000);
    const after = st.log.filter(r => r.path === '/api/session' && r.at >= t0);
    is('normal: ...and it keeps asking after the reply has landed', true, after.length >= 1);
    is('normal: ...with a conditional read the daemon answers 304', true, after.some(r => r.status === 304));
  }],

  // ── the owner is typing the next message ──────────────────────────────────────────
  // pollPaused() held the WHOLE poll while the composer had focus — so the keyboard would not
  // close under a half-typed message — and the reply then waited for the keyboard to go away.
  ['typing', async ({ b, st, has, say }) => {
    await b.evaluate(() => { const t = document.querySelector('.composer textarea'); t.focus(); return null; });
    await b.call('Input.insertText', { text: 'and also check the toolbox build' });
    st.holdPane = false;
    await sleep(500);
    say(REPLY);
    is('typing: the reply lands while the owner is typing the next message', true, !!(await until(async () => { await keepTyping(b); return has(REPLY); }, 9000)));
    is('typing: ...and the box keeps its focus', true, await b.evaluate(() => {
      const a = document.activeElement; return !!a && a.tagName === 'TEXTAREA' && a.isConnected; }));
    is('typing: ...and its words', 'and also check the toolbox build',
       await b.evaluate(() => { const t = document.querySelector('.composer textarea'); return t ? t.value : ''; }));
    is('typing: the pending dialog waits until the 2 s typing pause', true, await pauseAndAnswer(b));
    is('typing: the draft is back in the box after answering', [true, 'and also check the toolbox build'], await visibleDraft(b));
  }],

  // ── a slow daemon ─────────────────────────────────────────────────────────────
  // 7 s a read, past the client's 5 s poll: the old client sent the next one anyway, and a
  // backlog of them is what came back as a burst. The grid is slow too, because a Mac too
  // busy to read a transcript quickly is too busy for everything else.
  ['slow', async ({ st, has, say }) => {
    st.delay = () => 7000; st.slowAll = 7000;
    st.maxInflight = st.inflight; st.maxBusy = st.busy;
    await sleep(500);
    say(REPLY);
    is('slow: with every read taking 7 s, the reply still appears', true, !!(await until(() => has(REPLY), 24000)));
    is('slow: ...and never more than one transcript read is in flight', 1, st.maxInflight);
    // One read per poller, never a backlog: the app's (the digest), the project's (its grid), the
    // chat's and the pane's. A poller that started a read behind a slow one would make it five, and
    // the backlog this was measured as was dozens.
    is('slow: ...nor more than one read per poller (four on this screen)', true, st.maxBusy <= 4);
    if (process.env.CHAT_LANDS_DEBUG) console.error('slow: maxBusy', st.maxBusy);
  }],

  // ── a slow answer overtaken by a fast one ─────────────────────────────────────────
  // The read that was asked BEFORE the reply was written answers AFTER one that has it. The
  // screen must keep the newer: drawing whichever came back last puts the reply on screen and
  // then takes it away again.
  // A MESSAGE FIRST, so the slow read carries something the screen does not hold. Without it
  // that read's snapshot is the page already drawn, it comes back a 304, and "the older read
  // landed and was drawn" cannot happen in this scenario at all — measured: a client with no
  // sequence check passed it.
  ['stale', async ({ b, st, has, say }) => {
    const n0 = st.reads;
    say('Reading the retry tests before changing them.');
    st.delay = (n) => (n === n0 + 1 ? 9000 : 0);    // the next read: asked after that, before the reply
    await until(() => st.reads > n0, 8000);
    // Long enough that it is worth not waiting for, and then the reply.
    await sleep(3500);
    say(REPLY);
    // A second read, as anything that re-reads does: the 5 s poll for the old client, the
    // window taking focus for any client.
    await b.evaluate(() => { window.dispatchEvent(new Event('focus')); return null; });
    const shown = await until(() => has(REPLY), 12000);
    is('stale: the reply appears', true, !!shown);
    is('stale: ...and an older read landing later never takes it off the screen', true, shown ? await staysFor(has, 9000) : false);
  }],

  // ── a 429 burst ───────────────────────────────────────────────────────────────
  // The daemon says wait 20 s. A client that asks again before then spends the bucket it is
  // being told is empty — the old one asked every 5 s regardless — and one that never asks
  // again is the chat that never updates.
  ['429', async ({ st, has, say }) => {
    await sleep(500);
    const t0 = Date.now();
    st.limitedUntil = t0 + 20000;
    say(REPLY);
    const shown = await until(() => has(REPLY), 30000);
    const limited = st.log.filter(r => r.at >= t0 && r.at < st.limitedUntil && r.path.startsWith('/api/') && r.path !== '/api/health');
    is('429: told to wait 20 s, the client asks at most twice in that time (once per poller)', true, limited.length <= 2);
    is('429: ...and the reply appears once the daemon answers again', true, !!shown);
    is('429: ...within 4 s of it doing so', true, !!shown && Date.now() - st.limitedUntil < 4000);
  }],

  // ── backgrounded and resumed ──────────────────────────────────────────────────────
  // A read is in flight when the app leaves the screen; the reply is written while it is away;
  // it comes back. The reply has to be on screen at once — and stay there when the read from
  // before the background finally answers with what the transcript held then.
  ['resume', async ({ b, st, has, say }) => {
    const n0 = st.reads;
    st.delay = (n) => (n === n0 + 1 ? 9000 : 0);
    await until(() => st.reads > n0, 8000);
    await b.evaluate(() => { window.__setHidden(true); return null; });
    say(REPLY);
    await sleep(1500);
    await b.evaluate(() => { window.__setHidden(false); return null; });
    const shown = await until(() => has(REPLY), 3000);
    is('resume: the reply is on screen within 3 s of coming back', true, !!shown);
    is('resume: ...and the read from before the background does not take it away', true, shown ? await staysFor(has, 8000) : false);
  }],

  // ── a slow read of the session just left ───────────────────────────────────────────
  // Swiped to the next session while a read of this one was still out: when it answers, it
  // answers for a screen that has gone, and drawing it would put one session's conversation
  // under another's name.
  ['switch', async ({ b, st, has }) => {
    const n0 = st.reads, mine = st.convo[SESSION][st.convo[SESSION].length - 1].text;
    const theirs = st.convo[OTHER][st.convo[OTHER].length - 1].text;
    st.delay = (n, who) => (who === SESSION && n > n0 ? 6000 : 0);
    await until(() => st.reads > n0, 8000);
    await b.evaluate(() => {
      const c = document.querySelector('.chat'), r = c.getBoundingClientRect(), y = r.top + r.height / 2;
      const ev = (type, x) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerType: 'touch' }));
      ev('pointerdown', r.left + r.width * 0.8); ev('pointerup', r.left + r.width * 0.2);
      return null;
    });
    is('switch: a swipe opens the next session', true, !!(await until(() => has(theirs), 8000)));
    let leaked = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) { if (await has(mine)) { leaked = true; break; } await sleep(100); }
    is("switch: ...and the last session's slow read never draws there", false, leaked);
  }],

  // ── a wide table and a wide code line keep where the owner scrolled them ─────────────────
  // Reported from the phone and a desktop browser alike: scroll a table sideways, and it snaps
  // back to its first column — every poll rebuilt the message list, and a new element starts
  // at scrollLeft 0. So: scrolled, then a poll that brings nothing (which must change NO DOM
  // at all), then one that brings a message (which must add it and touch nothing else).
  ...['phone', 'desktop'].map((where) => [`scroll-${where}`, async ({ b, st, has, say }) => {
    const n = `scroll (${where})`;
    const wide = await b.evaluate(() => {
      const t = [...document.querySelectorAll('.chat .md-table:not(.fit)')].pop(), c = [...document.querySelectorAll('.chat .md-code')].pop();
      const out = {};
      for (const [k, e] of [['table', t], ['code', c]]) {
        if (!e) { out[k] = -1; continue; }
        e.scrollLeft = 140; e.__gfMark = k; out[k] = e.scrollLeft;
      }
      return out;
    });
    is(`${n}: fixture: the table is wider than its bubble, and scrolled`, true, wide.table > 0);
    is(`${n}: fixture: the code line is too, and scrolled`, true, wide.code > 0);
    // Text selected in the bubble above, as someone copying a number out of it would.
    await b.evaluate(() => {
      const td = [...document.querySelectorAll('.chat .md-table:not(.fit) td')].find(x => /4120 ms/.test(x.textContent));
      const r = document.createRange(); r.selectNodeContents(td);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); return null;
    });
    // A turn that ended with no answer leaves its ship waiting where the answer would land, for up
    // to SHIP_WAIT_MS, and then it sails off (session.jsx Chat). That is the last turn ending, not
    // a poll, and opened inside those 4 s the count below caught it leaving: 3 changes to the
    // ship's own row, the old client and this one alike, on a run that started soon enough.
    // Counted from once it has gone.
    await until(() => b.evaluate(() => !document.querySelector('.chat .thinking-ship')), 8000);
    // Every mutation in the conversation from here, so "nothing changed" is counted rather than
    // inferred. The chat, not the whole app: the session's header and the list beside it have
    // polls of their own, and what this asks is whether the MESSAGE LIST was rebuilt.
    // Each one is written down as WHAT changed, not counted: a red that said "1" twice on one
    // runner said nothing about which node it was, and the fix depends on whether it is the list
    // being rebuilt or something of the chat's own that moves on a clock.
    await b.evaluate(() => {
      window.__muts = [];
      const at = (n) => {
        const e = n && n.nodeType === 1 ? n : n?.parentElement;
        if (!e) return '?';
        const k = e.closest('[data-k]')?.getAttribute('data-k');
        return `${e.tagName.toLowerCase()}${e.classList.length ? '.' + [...e.classList].join('.') : ''}${k ? ` in [data-k=${k}]` : ''}`;
      };
      const cut = (v) => v == null ? 'null' : JSON.stringify(String(v).slice(0, 80));
      new MutationObserver((l) => { for (const m of l) {
        if (window.__muts.length >= 8) return;
        window.__muts.push(m.type === 'attributes' ? `${m.attributeName} of ${at(m.target)}: ${cut(m.oldValue)} -> ${cut(m.target.getAttribute(m.attributeName))}`
          : m.type === 'characterData' ? `text of ${at(m.target)}: ${cut(m.oldValue)} -> ${cut(m.target.data)}`
          : `children of ${at(m.target)}: +${[...m.addedNodes].map(at).join(',') || 0} -${[...m.removedNodes].map(at).join(',') || 0}`);
      } }).observe(document.querySelector('.chat'), { subtree: true, childList: true, attributes: true, characterData: true,
                                                    attributeOldValue: true, characterDataOldValue: true });
      return null;
    });
    const t0 = Date.now();
    await sleep(6500);                         // past the 5 s poll AND the chat's own
    const asked = st.log.filter(r => r.path === '/api/session' && r.at >= t0).length;
    is(`${n}: the chat polled while nothing changed`, true, asked >= 1);
    is(`${n}: ...and a poll that brought nothing changed no DOM in the chat at all`, [], await b.evaluate(() => window.__muts));
    const where1 = await b.evaluate(() => ({ t: ([...document.querySelectorAll('.chat .md-table:not(.fit)')].pop() || {}).scrollLeft,
      c: ([...document.querySelectorAll('.chat .md-code')].pop() || {}).scrollLeft }));
    is(`${n}: ...the table is where it was scrolled to`, wide.table, where1.t);
    is(`${n}: ...and so is the code line`, wide.code, where1.c);
    say(REPLY);
    is(`${n}: a new message arrives`, true, !!(await until(() => has(REPLY), 9000)));
    await sleep(500);
    const after = await b.evaluate(() => {
      const t = [...document.querySelectorAll('.chat .md-table:not(.fit)')].pop(), c = [...document.querySelectorAll('.chat .md-code')].pop();
      return { t: t && t.scrollLeft, c: c && c.scrollLeft, same: !!t && t.__gfMark === 'table' && !!c && c.__gfMark === 'code',
               sel: String(getSelection()) };
    });
    is(`${n}: ...and the table keeps its scroll`, wide.table, after.t);
    is(`${n}: ...and the code line keeps its scroll`, wide.code, after.c);
    is(`${n}: ...because they are the same elements, not rebuilt ones`, true, after.same);
    is(`${n}: ...and the selection in it survives`, '4120 ms', after.sel.trim());
  }, { desktop: where === 'desktop', wide: true }]),

  // ── the owner scrolled up to read history ─────────────────────────────────────────
  // The conversation's own scroll: up in the history, a poll and a new message must leave the
  // reader where they are — not at the bottom, and not at the top.
  // WHERE THE READER IS is the message on screen, not the scroll offset: a list that loses a
  // message above them keeps its scrollTop and still moves them by that message's height. So both
  // are asked — the offset, and the message at the top of the screen staying where it was drawn.
  ['history', async ({ b, st, has, say }) => {
    const shot = async (state) => {
      if (!process.env.CHAT_LANDS_SHOTS) return;
      fs.mkdirSync(process.env.CHAT_LANDS_SHOTS, { recursive: true });
      const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.CHAT_LANDS_SHOTS, `history-${state}.png`), Buffer.from(data, 'base64'));
    };
    const up = await b.evaluate(() => {
      const c = document.querySelector('.chat');
      c.scrollTop = Math.max(0, Math.floor((c.scrollHeight - c.clientHeight) / 3));
      c.dispatchEvent(new Event('scroll'));
      const top = c.getBoundingClientRect().top;
      const m = [...c.querySelectorAll('[data-k]')].find(n => n.getBoundingClientRect().bottom > top + 1);
      if (m) m.__gfAnchor = 1;
      const read = (event) => ({ event, at: performance.now(), top: c.scrollTop,
        end: c.scrollHeight - c.clientHeight, y: m ? m.getBoundingClientRect().top : null,
        box: c.getBoundingClientRect().top, height: c.clientHeight, fonts: document.fonts.status });
      window.__historyScroll = [read('fixture')];
      c.addEventListener('scroll', () => window.__historyScroll.push(read('scroll')));
      new ResizeObserver(() => window.__historyScroll.push(read('resize'))).observe(c);
      document.fonts.ready.then(() => window.__historyScroll.push(read('fonts ready')));
      return read('fixture');
    });
    const at = () => b.evaluate(() => {
      const c = document.querySelector('.chat'), m = [...c.querySelectorAll('[data-k]')].find(n => n.__gfAnchor);
      return { top: c.scrollTop, y: m ? m.getBoundingClientRect().top : null, box: c.getBoundingClientRect().top };
    });
    // The header can grow after the reader scrolls. Holding the message at its
    // screen position then requires increasing scrollTop by that same growth.
    const still = (now) => Math.abs(now.top - (up.top + now.box - up.box)) <= 1 &&
      now.y != null && up.y != null && Math.abs(now.y - up.y) <= 1;
    const diagnostic = (now) => b.evaluate((initial, now) => ({ initial, now, events: window.__historyScroll }), up, now);
    is('history: fixture: the chat is scrolled up, away from the end', true, up.top > 0 && up.top < up.end - 50 && up.y != null);
    await shot('before-metadata');
    // Release only after the reader's position is recorded: no runner speed can
    // make this miss the late header layout that used to move them once.
    st.holdGrid = false;
    if (!await until(() => b.evaluate(() => !!document.querySelector('.sess-meta .pill') && !document.querySelector('.sess-head .sk-ghost')), 8000)) throw new Error('history metadata did not arrive');
    await sleep(6500);
    const a1 = await at();
    is('history: a poll leaves the reader where they were', true, still(a1) || await diagnostic(a1));
    await shot('after-poll');
    say(REPLY);
    await until(() => has(REPLY), 9000);
    await sleep(500);
    const a2 = await at();
    is('history: ...and so does a new message', true, still(a2) || await diagnostic(a2));
    await shot('after-message');
    if (process.env.CHAT_LANDS_DEBUG) console.error('history scroll trace', JSON.stringify(await b.evaluate(() => window.__historyScroll)));
  }, { holdGrid: true }],

  // ── opening a chat: it loads, whatever the first read does ──────────────────────────
  // "Sometimes opening a chat shows nothing until I SEND a message." The first read of the
  // conversation can be slow (the daemon's log had 8-26 s), refused (429) or fail, and the
  // old client had two ways to leave the screen empty after it: the read was retried only by
  // the 5 s poll, which is held while the composer has focus — and a phone owner opening a
  // chat taps straight into the box — and a read that DID land while they typed was not drawn
  // (renderUnlessTyping) until something forced a render, which a send does. So: open, type
  // at once, and the conversation must arrive with nothing sent; and while it has not, the
  // screen says so in words, not with an empty list.
  ...[['slow', (n) => null, 6000], ['429', (n) => (n === 1 ? '429' : null), 0], ['fail', (n) => (n === 1 ? 'fail' : null), 0],
      ['hang', (n) => (n === 1 ? 'hang' : null), 0]].map(([kind, first, slow]) => [`open-${kind}`, async ({ b, st, has, last }) => {
    const n = `open (${kind})`;
    await b.evaluate(() => { const t = document.querySelector('.composer textarea'); if (t) t.focus(); return null; });
    await b.call('Input.insertText', { text: 'check the billing-svc build' });
    st.holdPane = false;
    let said = '', skeleton = false;
    const t0 = Date.now();
    const shown = await until(async () => {
      await keepTyping(b);
      if (await has(last)) return true;
      const st = await b.evaluate(() => { const c = document.querySelector('.chat'), l = c && c.querySelector('.loading');
        return { line: l ? l.textContent : '', busy: !!c && c.getAttribute('aria-busy') === 'true' && !!c.querySelector('.bubble.skel') }; });
      if (st.line) said = st.line;
      if (st.busy) skeleton = true;
      return false;
    }, kind === 'hang' ? 25000 : 15000);
    said = (await b.evaluate(() => (window.__said || []).join(' | '))) || said;
    is(`${n}: the conversation appears without sending anything`, true, !!shown);
    // Waiting is drawn as the skeleton, without words (the phone's rule since v70); a read that
    // FAILED is said in words, with the reason and that it is being asked again.
    // A read that never answers is given up on and asked again at once, so it is a wait too:
    // the "retrying" line is up only for the instant between the two.
    if (kind === 'slow' || kind === 'hang') is(`${n}: ...and while it waited, the chat drew its skeleton`, true, skeleton);
    else is(`${n}: ...and once a read had failed, the chat said it was retrying`, true, /retrying/.test(said));
    is(`${n}: ...and nothing was sent`, 0, st.log.filter(r => r.path === '/api/verb').length);
    is(`${n}: ...and the half-typed message is still in the box`, 'check the billing-svc build',
       await b.evaluate(() => { const t = document.querySelector('.composer textarea'); return t ? t.value : ''; }));
    is(`${n}: the pending dialog opens after typing pauses`, true, await pauseAndAnswer(b));
    is(`${n}: answering returns the visible draft`, [true, 'check the billing-svc build'], await visibleDraft(b));
    if (process.env.CHAT_LANDS_DEBUG) console.error(n, Date.now() - t0, 'ms', JSON.stringify(said));
  }, { open: (st) => { st.first = first; if (slow) st.delay = (k) => (k === 1 ? slow : 0); } }]),

  // ── older messages load by scrolling up ─────────────────────────────────────────────
  // "AUTO-LOAD older messages": the reader scrolls to the top and the page above arrives with
  // no press, prepended so the message they were reading stays exactly where it was; one fetch
  // at a time; at the start a quiet marker, and nothing fetched after it.
  ['older-auto', async ({ b, st, has }) => {
    const olderAsked = () => st.log.filter(r => r.path === '/api/session' && /\bbefore=/.test(r.url || '')).length;
    const toTop = () => b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); return null; });
    // The message at the top of the screen once the reader has scrolled up: its place on
    // screen is what must not change when the page above it arrives.
    await toTop();
    const anchor = await b.evaluate(() => {
      const c = document.querySelector('.chat'), top = c.getBoundingClientRect().top;
      const t = [...c.querySelectorAll('[data-k]')].find(n => n.getBoundingClientRect().bottom > top + 1);
      if (!t) return null;
      t.__gfAnchor = 1;
      return { y: t.getBoundingClientRect().top, text: t.textContent.slice(0, 40) };
    });
    is('older-auto: fixture: there is a message at the top of the screen', true, !!anchor);
    // The middle of the page directly above the one on screen (the newest 20 are on screen).
    const firstOlder = st.convo[SESSION][st.convo[SESSION].length - 30].text;
    const loaded = await until(() => has(firstOlder), 6000);
    is('older-auto: scrolled to the top, the older page loads with no press', true, !!loaded);
    await sleep(400);
    const y = await b.evaluate(() => { const t = [...document.querySelectorAll('.chat [data-k]')].find(n => n.__gfAnchor); return t ? t.getBoundingClientRect().top : null; });
    is('older-auto: ...and the message the reader was on did not move', true, !!loaded && y != null && anchor && Math.abs(y - anchor.y) <= 2);
    if (process.env.CHAT_LANDS_DEBUG) console.error('older-auto: anchor', JSON.stringify(anchor), 'now at', y);
    // Up again, page by page, to the start.
    let marker = false;
    for (let i = 0; i < 12 && !marker; i++) {
      await toTop(); await sleep(700);
      marker = await b.evaluate(() => !!document.querySelector('.chat .start') && /start of conversation/i.test(document.querySelector('.chat .start').textContent));
    }
    is('older-auto: at the start, a quiet "start of conversation" marker', true, marker);
    is('older-auto: ...and the very first message is there', true, await has(st.convo[SESSION][0].text));
    is('older-auto: ...one older page in flight at a time', 1, st.maxOlder);
    const n0 = olderAsked();
    for (let i = 0; i < 3; i++) { await toTop(); await sleep(400); }
    is('older-auto: ...and past the start nothing more is fetched', true, marker && olderAsked() === n0);
    is('older-auto: ...and no "load older" button, since nothing failed', 0,
       await b.evaluate(() => [...document.querySelectorAll('.chat button')].filter(x => /older|earlier/i.test(x.textContent)).length));
  }, { history: 56 }],

  // ...and when that fetch FAILS, the button comes back, as the only way to ask again: retrying
  // on every scroll event would be a retry loop at the speed of a thumb.
  ['older-fail', async ({ b, st, has }) => {
    st.olderFails = 1;
    const above = st.convo[SESSION][st.convo[SESSION].length - 30].text;
    await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); return null; });
    const said = await until(() => b.evaluate(() => { const r = document.querySelector('.chat .older'); return r && /did not load/.test(r.textContent) ? r.textContent : ''; }), 6000);
    is('older-fail: a failed older page says so at the top', true, !!said);
    const asked = st.log.filter(r => /\bbefore=/.test(r.url || '')).length;
    for (let i = 0; i < 3; i++) { await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); return null; }); await sleep(300); }
    is('older-fail: ...and scrolling does not keep retrying it', asked, st.log.filter(r => /\bbefore=/.test(r.url || '')).length);
    const pressed = await b.evaluate(() => { const x = [...document.querySelectorAll('.chat .older button')].find(n => /older|earlier/i.test(n.textContent)); if (!x) return false; x.click(); return true; });
    is('older-fail: ...with the button to ask again', true, pressed);
    is('older-fail: ...which loads it', true, !!(await until(() => has(above), 6000)));
  }, { history: 56 }],

  // ── an answer arrives, and is seen arriving ─────────────────────────────────────────
  // "still no animations when a message from ghost is sent: I see the loading but then it comes,
  // it's sloppy." The owner's own message rose in; the agent's answer popped in, and the ship that
  // stood for the work vanished on whichever read said the turn was over, before or after it.
  // The turn here ends and its answer lands in the same moment, two messages of it, read by the
  // client in whatever order its two polls bring them. What was DRAWN is logged by the page as it
  // happens, so a row that looks late still sees a ship that was up and gone.
  ['arrives', async ({ b, st, has, say }) => {
    st.answered = true;                       // no permission card: the agent is working
    const ship = await until(() => b.evaluate(() => !!document.querySelector('.chat .thinking-ship')), 8000);
    is('arrives: the agent at work is its ship at the foot of the chat', true, !!ship);
    is('arrives: the conversation there when the chat opened stands still', 0,
       await b.evaluate(() => document.querySelectorAll('.chat > .enter').length));
    await b.evaluate(() => {
      const log = window.__arrive = { reply: 0, turn: 0, gone: 0, leaving: 0, rows: [] };
      const t0 = performance.now();
      new MutationObserver(() => {
        const now = performance.now() - t0;
        const r = [...document.querySelectorAll('.chat > .msg.ai')].find(n => n.textContent.includes('suite is green on both legs'));
        if (r && !log.reply) {
          const c = getComputedStyle(r);
          log.reply = now || 1; log.rows.push({ cls: r.className, anim: c.animationName, delay: c.animationDelay });
          const next = r.nextElementSibling;
          if (next?.classList.contains('msg')) { const n = getComputedStyle(next); log.rows.push({ cls: next.className, anim: n.animationName, delay: n.animationDelay }); }
        }
        if (!document.querySelector('.chat .thinking .sr') && !log.turn) log.turn = now || 1;
        if (document.querySelector('.chat .thinking.leaving') && !log.leaving) log.leaving = now || 1;
        if (!document.querySelector('.chat .thinking-ship') && !log.gone) log.gone = now || 1;
      }).observe(document.querySelector('.chat'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      return null;
    });
    // CHAT_LANDS_SLOW_CARD=<ms>: from here on every read but the transcript's answers that much late,
    // the card's (the one that says the turn is over) among them, as on a runner slow at them.
    if (+process.env.CHAT_LANDS_SLOW_CARD) st.slowAll = +process.env.CHAT_LANDS_SLOW_CARD;
    st.cardStatus = 'ready';
    say(REPLY); say('Both legs of CI ran the new rows red first, then green.');
    is('arrives: the answer appears', true, !!(await until(() => has('ran the new rows red first'), 9000)));
    // THE SHIP GOES WHEN THE TURN IS READ AS OVER, and that is the card's read (the project's grid,
    // every 3 s), not the transcript's that brought the answer. Answer first, the ship rightly stays
    // until that read. The rows used to look 800 ms after the answer, which only held when the two
    // reads fell close together: a runner slow at the card's read had the ship still up and not yet
    // sailing, both rows red, every time (CHAT_LANDS_SLOW_CARD=1200). So they wait for it to go,
    // bounded by a card beat and the ship's own longest wait (4 s) with room, and then for the
    // sailing to end; either running out says what was drawn.
    const left = await until(() => b.evaluate(() => (window.__arrive.leaving || window.__arrive.gone ? true : null)), 9000);
    const sailed = left && await until(() => b.evaluate(() => !document.querySelector('.chat .thinking-ship')), 3000);
    const log = await b.evaluate(() => window.__arrive);
    const still = `the ship still up 9 s after the answer, the turn ${log.turn ? `drawn as over ${Math.round(log.turn - log.reply)} ms after it` : 'never drawn as over'}`;
    is('arrives: the answer comes in as an arrival', true, /\benter\b/.test(log.rows[0]?.cls || ''));
    is('arrives: ...moving', 'ai-in', log.rows[0]?.anim);
    is('arrives: ...and the message with it a step behind', ['ai-in', '0.04s'], [log.rows[1]?.anim, log.rows[1]?.delay]);
    is('arrives: the ship is still there when the answer comes', true, !!log.reply && (!log.gone || log.gone >= log.reply));
    is('arrives: ...and sails off rather than vanishing', true, left ? !!log.leaving : still);
    is('arrives: ...and is gone once it has', false, !left ? still : sailed ? false : 'still drawn 3 s after it began to sail');
    is('arrives: the chat is still at its end', true, await b.evaluate(() => { const c = document.querySelector('.chat'); return c.scrollHeight - c.scrollTop - c.clientHeight < 2; }));
  }],
  // ...and when the turn is read as over BEFORE its answer comes, which is the usual order on a
  // slow read: the last row is then the agent's own from mid-turn, and taken for the answer it sent
  // the ship off a second or two before the answer came, which is the jump this is all about.
  ['arrives-late', async ({ b, st, has, say }) => {
    st.answered = true;
    is('arrives-late: the agent at work is its ship', true, !!(await until(() => b.evaluate(() => !!document.querySelector('.chat .thinking-ship')), 8000)));
    // the moment the client drew the turn as over, on the page's own clock: what the ship's wait counts from
    await b.evaluate(() => { const t = window.__turn = { end: 0 };
      new MutationObserver(() => { if (!t.end && !document.querySelector('.chat .thinking .sr')) t.end = performance.now(); })
        .observe(document.querySelector('.chat'), { subtree: true, childList: true }); });
    st.cardStatus = 'ready';
    const ended = await until(() => b.evaluate(() => !document.querySelector('.chat .thinking .sr')), 8000);
    await sleep(1000);
    is('arrives-late: with the turn over and no answer yet, the ship waits for it', 'true true', `${!!ended} ${await b.evaluate(() => !!document.querySelector('.chat .thinking-ship'))}`);
    await b.evaluate(() => {
      const log = window.__late = { reply: 0, gone: document.querySelector('.chat .thinking-ship') ? 0 : -1 };   // -1: gone before the answer was even sent
      new MutationObserver(() => {
        if (!log.reply && [...document.querySelectorAll('.chat > .msg.ai')].some(n => n.textContent.includes('suite is green on both legs'))) log.reply = performance.now();
        if (!log.gone && !document.querySelector('.chat .thinking-ship')) log.gone = performance.now();
      }).observe(document.querySelector('.chat'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    // CHAT_LANDS_SAY_LAG=1500: the answer is said later still, as on a runner slow to get here.
    if (+process.env.CHAT_LANDS_SAY_LAG) await sleep(+process.env.CHAT_LANDS_SAY_LAG);
    say(REPLY);
    // THE ANSWER IS READ WHEN IT IS SAID, NOT ON THE POLL'S NEXT BEAT. A macOS runner said it after
    // the one read due near +2 s, and the next came at the idle pace, at +7 s, with the ship gone at
    // +4.2 s (CHAT_LANDS_SAY_LAG=1600 with CHAT_LANDS_NO_NUDGE=1 reproduces that on the old client).
    // The pace is the client's bug and waits-live is its row. Even at the live pace, the beat after
    // +2 s falls near +4 s, a coin toss against the ship's own 4 s on a runner that slow, and the
    // beat is not what this row is about. So the read is asked for at once, by the path the app
    // already reads on (a focus), and the margin is the rest of the 4 s rather than none.
    if (!process.env.CHAT_LANDS_NO_NUDGE) await b.evaluate(() => dispatchEvent(new Event('focus')));
    is('arrives-late: the answer appears', true, !!(await until(() => has(REPLY), 9000)));
    await sleep(800);
    const log = await b.evaluate(() => window.__late);
    // said with the timeline when it fails: the answer and the ship's going, from the turn's end
    const when = await b.evaluate(() => { const e = window.__turn.end, L = window.__late;
      return `answer +${Math.round(L.reply - e)} ms, ship gone ${L.gone > 0 ? `+${Math.round(L.gone - e)} ms` : L.gone ? 'before it was said' : 'not yet'}`; });
    is('arrives-late: ...with the ship still there to hand over to it', true, !!log.reply && log.gone !== -1 && (!log.gone || log.gone >= log.reply) ? true : when);
    is('arrives-late: ...which then sails', false, await b.evaluate(() => !!document.querySelector('.chat .thinking-ship')));
  }],
  // ...and while it waits, the chat is read at the live pace. It fell to the idle one (5 s) the moment
  // the turn was read as over, so a ship that waits 4 s was waiting on a read due after it had gone:
  // with the answer said a little late, it came in at +7 s and the ship had left at +4.2 s. No answer
  // is ever said here, so the wait runs out, and the ship has to go.
  //
  // THE PACE IS THE GAP BETWEEN THE FIRST TWO READS AFTER THE TURN IS DRAWN AS OVER. Not the first
  // read: its beat was armed while the agent still worked, so it is on time on the broken client too.
  // The one after it is armed with the turn already over, and is the first to show which pace the
  // client chose. And not a count in a window: two reads in 4 s put the second beat near +3.96 s, and
  // a runner a few ms slow read once, at +1960 ms. The bound is half a live beat short of the idle one.
  ['waits-live', async ({ b, st }) => {
    st.answered = true;
    is('waits-live: the agent at work is its ship', true, !!(await until(() => b.evaluate(() => !!document.querySelector('.chat .thinking-ship')), 8000)));
    // CHAT_LANDS_LATE_BEAT=1: that runner. The first read after the turn is held to +1960 ms and the
    // second to +4100 ms, so the pace is still the live one and the second misses a 4 s window.
    await b.evaluate((late) => { const t = window.__turn = { end: 0 };
      new MutationObserver(() => { if (!t.end && !document.querySelector('.chat .thinking .sr')) { t.end = performance.now(); performance.clearResourceTimings(); } })
        .observe(document.querySelector('.chat'), { subtree: true, childList: true });
      if (!late) return;
      const real = window.fetch.bind(window), notBefore = [1960, 4100];
      let n = 0;
      window.fetch = async (url, opt) => {
        if (t.end && /\/api\/session\b/.test(String(url && url.url || url))) {
          const wait = t.end + (notBefore[n++] || 0) - performance.now();
          if (wait > 0) await new Promise(r => setTimeout(r, wait));
        }
        return real(url, opt);
      };
    }, !!process.env.CHAT_LANDS_LATE_BEAT);
    st.cardStatus = 'ready';
    const ended = await until(() => b.evaluate(() => !!window.__turn.end), 8000);
    const readsNow = () => b.evaluate(() => { const e = window.__turn.end;
      return performance.getEntriesByType('resource').filter(x => /\/api\/session\b/.test(x.name)).map(x => Math.round(x.startTime - e)).filter(t => t >= 0); });
    // waited for, not slept for: long enough that an idle-paced second read is seen and named
    let reads = [];
    await until(async () => (reads = await readsNow()).length >= 2, LIVE_MS + 2 * IDLE_MS);
    is('waits-live: while the ship waits for its answer, the chat is read at the live pace', true,
      !!ended && reads.length >= 2 && reads[1] - reads[0] < IDLE_MS - LIVE_MS / 2 ? true : `${reads.length} read(s) after the turn, at +${reads.slice(0, 2).join(', +')} ms`);
    is('waits-live: ...and with no answer by the end of the wait, the ship goes', true,
      !!(await until(() => b.evaluate(() => !document.querySelector('.chat .thinking-ship')), 7000)));
  }],
  // ...and to a person who asked for less motion it is simply there, the ship gone with the turn.
  ['arrives-reduced', async ({ b, st, has, say }) => {
    st.answered = true;
    is('arrives-reduced: the ship is up while the agent works', true, !!(await until(() => b.evaluate(() => !!document.querySelector('.chat .thinking-ship')), 8000)));
    st.cardStatus = 'ready';
    say(REPLY);
    is('arrives-reduced: the answer appears', true, !!(await until(() => has(REPLY), 9000)));
    is('arrives-reduced: ...without moving', 'none', await b.evaluate(() => {
      const r = [...document.querySelectorAll('.chat > .msg.ai')].find(n => n.textContent.includes('suite is green on both legs'));
      return r ? getComputedStyle(r).animationName : 'no row';
    }));
    is('arrives-reduced: ...and the ship is gone with the turn, not held for it', false,
       !!(await until(() => b.evaluate(() => !!document.querySelector('.chat .thinking.leaving')), 3000)));
  }, { reduce: true }],

  // ── after "load older" ────────────────────────────────────────────────────────────
  // Paging back used to freeze the transcript: "refetching would throw away the older messages
  // you deliberately went and got", so it stopped refetching at all.
  ['older', async ({ b, st, has, say }) => {
    const first = st.convo[SESSION][0].text;
    // Up to the ceiling, which is what loads the page above now (older-auto).
    await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); return null; });
    is('older: the older page is loaded', true, !!(await until(() => has(first), 5000)));
    say(REPLY);
    is('older: after loading older messages, a new reply still appears', true, !!(await until(() => has(REPLY), 9000)));
    is('older: ...and the older messages are still there', true, await has(first));
  }],
];

let failed = null;
try {
  // AT MOST FOUR CHROMES AT ONCE: each scenario is a browser of its own, and a machine running
  // a fleet has other things to do.
  // CHAT_LANDS_ONLY=<name>[,<name>]: the named scenarios alone, for working on one.
  const only = (process.env.CHAT_LANDS_ONLY || '').split(',').filter(Boolean);
  const queue = SCENARIOS.filter(([n]) => !only.length || only.includes(n));
  const lanes = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) { const [name, run, opts] = queue.shift(); await scenario(name, run, opts); }
  });
  await Promise.all(lanes);
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { skipGroup('an open chat converges', 'no chrome to run the client in'); done(0); }
  failed = e;
}
if (failed) { console.error(String(failed && failed.stack || failed)); }
// Grouped by scenario rather than by finishing order, so a diff between two runs lines up.
const order = SCENARIOS.map(([n]) => n);
const scen = (r) => { const h = r.split(':')[0]; const m = /^scroll \((\w+)\)$/.exec(h); return order.indexOf(m ? `scroll-${m[1]}` : h); };
rows.sort((a, b) => scen(a) - scen(b));
done(failed ? 1 : 0);
