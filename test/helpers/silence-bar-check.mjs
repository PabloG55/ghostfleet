#!/usr/bin/env node
// test/helpers/silence-bar-check.mjs — one lost read is not "your computer isn't answering": when the bar across the
// top may be there, what is asked again, and what is not. The real client in a real browser, its own server.
//
//     node test/helpers/silence-bar-check.mjs                   # one "name <US> want <US> got" row per check
//     node test/helpers/silence-bar-check.mjs --only back,hung  # some of: back, hung, seven, minute, sent, refused, silent, network, signin
//     node test/helpers/silence-bar-check.mjs --web <dir>       # another built client (how each row was seen red)
//
// THE BAR IS WATCHED, NOT LOOKED AT: an observer in the page asks at every change of it whether the bar is there, and
// keeps when it came, what it said and when it went. A look every so often misses one that stands for a tenth of a second.
// THE PAGE IS REALLY HIDDEN, by another tab in front of it, in a browser of its own for each scenario.
// EVERY ANSWER CLOSES ITS CONNECTION: on one it has used before, Chrome asks a lost request again by itself, below the
// page, and that would be counted here as the client's.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, opensWith, bypassWorker } from '../../lib/browser.mjs';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const ONLY = opt('--only').split(',').filter(Boolean);
const US = '\x1f';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const now = () => Math.floor(Date.now() / 1000);
const READS_A_MINUTE = 240;              // fleet-serve's own (bin/fleet-serve.mjs, `rate`), counted here the same way

async function server() {
  const card = (name, over = {}) => ({ name, label: null, status: 'ready', folder: name, branch: 'main', agent: 'claude', pr: null, msg: '', age: 60, attached: false,
    sched: null, limit_at: null, lead: name === 'master', exited: false, parent: null, workers: null, sub_head: false, ...over });
  const st = {
    names: ['acme-api', 'acme-web'],
    fate: () => 'ok',                    // (path, nth read of it, query) → ok | drop | hang | refuse
    nth: {}, reads: [], posts: [], items: [], hold: false, limited: 0, most: 0,
  };
  const json = (res, code, j, more = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close', ...more }); res.end(JSON.stringify(j)); };
  const cards = () => [card('master'), card('docs-pass', { status: 'working' })];
  const handler = (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, q = (k) => u.searchParams.get(k) || '';
    if (!p.startsWith('/api/')) {
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    if (req.method === 'POST') {
      let raw = ''; req.on('data', c => { raw += c; });
      return req.on('end', () => {
        let b = {}; try { b = JSON.parse(raw); } catch {}
        if (p === '/api/verb') st.posts.push(b.tool);
        if (p === '/api/verb' && st.hold) return;     // it arrived, and its answer is still out
        json(res, 200, { ok: true, text: 'ok' });
      });
    }
    const at = Date.now(), n = st.nth[p] = (st.nth[p] || 0) + 1, fate = st.fate(p, n, u.search);
    st.reads.push({ at, p, fate, q: u.search });
    const minute = st.reads.filter(r => at - r.at < 60000).length;
    st.most = Math.max(st.most, minute);
    if (minute > READS_A_MINUTE) { st.limited++; return json(res, 429, { ok: false, text: 'rate limited' }, { 'retry-after': '5' }); }
    if (fate === 'hang') return;
    if (fate === 'drop') return req.socket.destroy();
    if (fate === 'refuse') return json(res, 401, { ok: false, text: 'session over' });
    if (p === '/api/health') return json(res, 200, { ok: true, version: 'silence-bar-check' });
    if (p === '/api/projects') return json(res, 200, { ok: true, hosts: [], jarvis_enabled: false, projects: st.names.map(name => ({ name, profile: 'work', path: `/Users/you/gf-demo/${name}`, agent: null, model: null, sched: null,
      sessions: { need: 0, working: 0, parked: 0, total: 2 }, session_list: cards().map(c => ({ name: c.name, status: c.status, ts: now() - 60, lead: c.lead })) })) });
    if (p === '/api/grid') return json(res, 200, { ok: true, project: q('project'), profile: 'work', counts: {}, cards: cards() });
    if (p === '/api/settings') return json(res, 200, { global_nudge: false, sessions: {} });
    if (p === '/api/ui-mode') return json(res, 200, { ok: true, mode: 'ghostfleet', ask: false });
    if (p === '/api/waiting') return json(res, 200, { ok: true, items: st.items, away: [] });
    if (p === '/api/pane') return json(res, 200, { ok: true, project: q('project'), session: q('session'), scrollback: 0, at: now(), pane: '', prompt: null });
    if (p === '/api/session') return json(res, 200, { ok: true, session: q('session'), total: 2, window_truncated: false, next_before: null, queue: [],
      messages: [{ ts: now() - 90, role: 'user', text: 'earlier' }, { ts: now() - 80, role: 'assistant', text: 'done' }] });
    return json(res, 404, { ok: false, text: 'not in the fake' });
  };
  let s = null, port = 0;
  const up = () => new Promise((ok, no) => { s = http.createServer(handler); s.on('error', no); s.listen(port, '127.0.0.1', () => { port = s.address().port; ok(); }); });
  const down = () => new Promise(r => { s.close(r); s.closeAllConnections(); });
  await up();
  return { st, up, down, base: `http://127.0.0.1:${port}` };
}

const init = (lang) => `(() => {
  try {
    if (!sessionStorage.getItem('opened')) sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'silence-token', exp: Date.now() / 1000 + 3600 }));
    ${opensWith({ 'gfw.lang': lang, 'gfw.rail': '0', 'gfw.asOpen': '0', 'gf.claudeSignin.offered': '1' })}
  } catch {}
  // The bar, at every change of the page; the list's reads as the page makes them; when it was last shown; when a name came.
  const W = window.__w = { bars: [], asks: [], shown: 0, name: '', named: 0, off: null };
  new MutationObserver(() => {
    const b = document.querySelector('.demo-bar.off'), open = W.bars[W.bars.length - 1], now = Date.now();
    if (b && (!open || open.to)) W.bars.push({ from: now, to: 0, says: b.textContent });
    if (!b && open && !open.to) open.to = now;
    if (W.name && !W.named && document.querySelector('.app')?.textContent.includes(W.name)) W.named = now;
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) W.shown = Date.now(); }, true);
  const ask = window.fetch;
  window.fetch = (u, o) => {
    if (!String((u && u.url) || u).includes('/api/projects?')) return ask(u, o);
    const r = { at: Date.now(), ok: 0, bad: 0 }; W.asks.push(r);
    return ask(u, o).then((x) => { r.ok = Date.now(); return x; }, (e) => { r.bad = Date.now(); throw e; });
  };
  const line = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine').get;
  Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get() { return W.off === null ? line.call(this) : !W.off; } });
})();`;

async function play(name, { at = '#/', size = [1280, 800], lang = 'en', setup = () => {} }, run) {
  const rows = [], is = (n, want, got) => rows.push(n + US + JSON.stringify(want) + US + JSON.stringify(got));
  const d = await server(); setup(d.st);
  let b = null;
  try {
    b = await launch({ width: size[0], height: size[1], scale: 1, mobile: size[0] < 900 });
    await bypassWorker(b);
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: init(lang) });
    await b.call('Page.navigate', { url: `${d.base}/${at}` });
    const wait = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await sleep(30); } };
    const until = (fn, a, ms) => wait(() => b.evaluate(fn, a).catch(() => null), ms);
    if (!await until(() => !!document.querySelector('.app .main'), null, 20000)) throw new Error('the app did not open');
    let front = null;
    const o = { b, d, st: d.st, is, wait, until,
      w: () => b.evaluate(() => JSON.parse(JSON.stringify(window.__w))),
      // The list's reads, as the server had them.
      lists: () => d.st.reads.filter(r => r.p === '/api/projects'),
      hide: async () => { front = await b.newTab(); if (!await until(() => document.hidden)) throw new Error('the page was not hidden'); },
      show: async () => { await b.call('Target.closeTarget', { targetId: front.targetId }); if (!await until(() => !document.hidden)) throw new Error('the page did not come back'); },
      settled: () => until(() => window.__w.asks.some(r => r.ok)),
    };
    await run(o);
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) throw e;
    is(`${name}: ran`, 'yes', `no: ${String((e && e.stack) || e).split('\n').slice(0, 2).join(' ')}`);
  } finally { if (b) await b.close(); await d.down().catch(() => {}); }
  return rows;
}

// From the first question without an answer, by the page's own clock, to the bar.
const silence = (w) => { const last = Math.max(0, ...w.asks.map(r => (r.ok && r.ok <= w.bars[0]?.from ? r.ok : 0))); const q = w.asks.find(r => r.at >= last && !(r.ok && r.ok <= w.bars[0]?.from)); return q && w.bars[0] ? w.bars[0].from - q.at : -1; };
const inSix = (ms) => (ms >= 5900 && ms <= 10000 ? '6 to 10 s' : ms < 0 ? 'no bar' : `${ms} ms`);
const reading = (p) => p === '/api/projects';

const RUN = [
  // First, since it takes its minute whatever runs beside it.
  ['minute', 'minute', {}, async (o) => {
    await o.settled();
    const t0 = Date.now(); let asked = 0;
    for (let i = 0; i < 10; i++) {
      const n = o.lists().length;
      await o.hide(); await sleep(1500);
      await o.show();
      if (await o.wait(() => o.lists().length > n, 1000)) asked++;
      await sleep(Math.max(0, t0 + (i + 1) * 5800 - Date.now()));
    }
    const over = Date.now() - t0 <= 62000;
    o.is('hidden and shown ten times in a minute: the list is asked for at each return, and no read is refused (429), with room to spare', [10, 0, true, true],
      [asked, o.st.limited, over, o.st.most <= READS_A_MINUTE * 0.75 ? true : o.st.most]);
  }],
  // The list is older than its period when the page comes back, so the client before asks too, and its one read is the lost one.
  ['back', 'back', {}, async (o) => {
    await o.settled(); await sleep(500);
    await o.hide(); await sleep(6000);
    const n = o.lists().length; let lost = 0;
    o.st.fate = (p) => (reading(p) && !lost++ ? 'drop' : 'ok');
    await o.show(); await sleep(7000);
    const w = await o.w(), since = o.lists().slice(n);
    o.is('coming back, the first read is lost and the second answers: no bar at any moment', ['drop', 'ok', []], [since[0]?.fate, since[1]?.fate, w.bars.map(x => x.says)]);
    o.is('...and the second is asked at once', true, since[1]?.at - since[0]?.at < 1000);
  }],
  // Every read hangs, not only the list's: six of them hold every connection the browser gives a server.
  ...[['hung', 'a read from before never ends', 'before'], ['hung', 'the first read on coming back never ends', 'after']].map(([k, title, when]) => [k, `hung ${when}`, {}, async (o) => {
    await o.settled();
    let lost = 0;
    if (when === 'before') {
      o.st.fate = () => 'hang';
      // Out by the page's own account: the other reads may hold every connection, and then the server never sees this one.
      if (!await o.until(() => window.__w.asks.some(r => !r.ok && !r.bad), null, 9000)) throw new Error('no read was out');
      await sleep(1500);
    }
    await o.hide(); await sleep(when === 'before' ? 700 : 6000);
    o.st.names.push('billing-svc');
    o.st.fate = when === 'before' ? () => 'ok' : (p) => (reading(p) && !lost++ ? 'hang' : 'ok');
    await o.b.evaluate(() => { window.__w.name = 'billing-svc'; });
    await o.show();
    await o.until(() => window.__w.named, null, 5000);
    const w = await o.w(), took = w.named - w.shown;
    o.is(`coming back, ${title}: the new list is there within 2 s, and no bar`, [true, []], [w.named > 0 && took <= 2000 ? true : w.named ? `${took} ms` : 'never', w.bars.map(x => x.says)]);
    if (when === 'before') return;
    // The next one comes with the list's period, 5 s and at most half of one more. A poll that waits for the read that
    // hangs is silent until that one is 10 s old, 9 s after the answer.
    const ok = o.lists().filter(r => r.fate === 'ok').at(-1).at;
    const next = await o.wait(() => o.lists().find(r => r.at > ok), 15000);
    o.is('...and the list goes on at its period behind the read that hangs', true, next && next.at - ok < 8300 ? true : next ? `${next.at - ok} ms` : 'never');
  }]),
  // A read that hangs at each return, and the one after it answered: each must give its connection back, or six returns
  // take all a browser gives a server and the seventh asks nothing.
  ['seven', 'seven', {}, async (o) => {
    await o.settled(); await sleep(300);
    let answered = 0;
    for (let i = 1; i <= 8; i++) {
      await o.hide(); await sleep(300);
      let first = true;
      o.st.fate = (p) => (reading(p) && first ? (first = false, 'hang') : 'ok');
      if (i === 8) { o.st.names.push('billing-svc'); await o.b.evaluate(() => { window.__w.name = 'billing-svc'; }); }
      const n = o.lists().length;
      await o.show();
      if (i < 8 && await o.wait(() => { const since = o.lists().slice(n); return since[0]?.fate === 'hang' && since.some(r => r.fate === 'ok'); }, 4000)) answered++;
      await sleep(200);
    }
    await o.until(() => window.__w.named, null, 6000);
    const w = await o.w(), took = w.named - w.shown;
    o.is('eight returns, the first read hanging and the second answered at each: the new list is there within 2 s at the last, and no bar', [7, true, []],
      [answered, w.named > 0 && took <= 2000 ? true : w.named ? `${took} ms` : 'never', w.bars.map(x => x.says)]);
  }],
  ...[
    ['a message', '#/p/acme-api/s/docs-pass', 'fleet_send', async (o) => {
      await o.until(() => document.querySelectorAll('.chat .msg').length > 1);
      await o.b.evaluate(() => document.querySelector('.composer textarea').focus());
      await o.b.call('Input.insertText', { text: 'run the export again' }); await sleep(100);
      await o.b.evaluate(() => document.querySelector('.composer button[type=submit]').click());
    }],
    ['an answer', '#/queue', 'fleet_send', async (o) => {
      const find = () => o.until(() => { const n = [...document.querySelectorAll('.foryou-choices button')].find(x => /turn them off/.test(x.textContent) && x.getAttribute('aria-disabled') !== 'true'); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await find(); await sleep(1700); const [x, y] = await find();
      for (const type of ['mousePressed', 'mouseReleased']) await o.b.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }],
    ['a tap', '#/p/acme-api/s/docs-pass', 'fleet_interrupt', async (o) => {
      const find = (w) => [...document.querySelectorAll('.session button')].some(x => x.textContent.trim() === w && !x.disabled);
      await o.until(find, en['sess.interrupt']); await sleep(500);
      await o.b.evaluate((w) => [...document.querySelectorAll('.session button')].find(x => x.textContent.trim() === w).click(), en['sess.interrupt']);
    }],
  ].map(([what, at, tool, press]) => ['sent', `sent, ${what}`, { at, setup: (st) => {
    st.items = [{ project: 'acme-api', session: 'docs-pass', key: 'k21', id: '21', source: 'question', state: 'question', n: 1, text: 'Turn off the old routes?', options: [{ key: 'a', text: 'turn them off' }, { key: 'b', text: 'wait a month' }], recommended: 'a', reason: '', since: now() - 600, at: now() - 600 }];
  } }, async (o) => {
    await o.settled();
    o.st.hold = true;
    await press(o);
    const left = !!await o.wait(() => o.st.posts.includes(tool));
    // Every read is out with it when the page is hidden.
    o.st.fate = () => 'hang'; await o.wait(() => o.lists().some(r => r.fate === 'hang'), 9000);
    await o.hide(); await sleep(700); o.st.fate = () => 'ok';
    const n = o.lists().length;
    await o.show(); const again = !!await o.wait(() => o.lists().length > n, 2000);
    await sleep(4000);
    o.is(`${what} that is out when the page is hidden: the list is asked for again, and it reaches the server once`, [true, true, 1], [left, again, o.st.posts.filter(x => x === tool).length]);
  }]),
  ...['refused', 'silent'].map((how) => [how, how, {}, async (o) => {
    await o.settled(); await sleep(500);
    if (how === 'refused') await o.d.down(); else o.st.fate = () => 'hang';
    await o.until(() => window.__w.bars.length, null, 20000);
    await sleep(500);
    const w = await o.w(), name = how === 'refused' ? 'gone, the connection refused' : 'gone, no answer at all';
    o.is(`${name}: the bar comes 6 to 10 s after the first question without an answer, says how old the page is, and the list stays`, ['6 to 10 s', en['phone.offline'].replace('{ago}', en['ago.now']), true],
      [inSix(silence(w)), w.bars[0]?.says, await o.b.evaluate(() => document.querySelector('.app').textContent.includes('acme-web'))]);
    if (how === 'refused') await o.d.up(); else o.st.fate = () => 'ok';
    await o.until(() => window.__w.bars.length && window.__w.bars.at(-1).to, null, 40000);
    const v = await o.w(), ok = v.asks.find(r => r.ok > (v.bars[0]?.from || Infinity))?.ok, gone = v.bars[0]?.to;
    o.is(`${name}: ...and that bar goes with the first answer, once and for all`, ['6 to 10 s', 1, true], [inSix(silence(w)), v.bars.length, !!ok && !!gone && gone - ok < 500 ? true : `answer ${ok}, gone ${gone}`]);
  }]),
  ...[['en', en], ['es', es]].map(([lang, L]) => ['network', `network ${lang}`, { lang }, async (o) => {
    await o.settled(); await sleep(300);
    const net = (offline) => o.b.call('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await net(true);
    await o.until(() => window.__w.bars.length, null, 9000);
    let w = await o.w(); const bad = w.asks.find(r => r.bad)?.bad;
    o.is(`${lang}: no network and a failed read: it is said at once, as the device's`, [L['phone.noNetwork'].replace('{ago}', L['ago.now']), true], [w.bars[0]?.says, !!w.bars[0] && w.bars[0].from - bad < 500]);
    // The bar goes when the network is back, a moment before the first answer: the failed read stands until that one.
    await net(false); await o.until(() => window.__w.bars.at(-1)?.to && window.__w.asks.at(-1).ok > window.__w.bars.at(-1).from, null, 9000); await sleep(200);
    // The device says it has none, and the computer answers all the same: the client is on the computer itself.
    await o.b.evaluate(() => { window.__w.off = true; dispatchEvent(new Event('offline')); });
    const had = (await o.w()).bars.length, n = o.lists().length;
    await o.wait(() => o.lists().length > n + 1, 15000); await sleep(300);
    o.is(`${lang}: ...the bar of the failed read goes, and with no network and reads that are answered there is none`, [L['phone.noNetwork'].replace('{ago}', L['ago.now']), 1, 1, true], [w.bars[0]?.says, had, (await o.w()).bars.length, o.lists().length > n + 1]);
  }]),
  // The sign-in is proved by a read of the same address without the sessions: that one is answered, or there is no app.
  ...[['en', en], ['es', es]].map(([lang, L]) => ['network', `never read ${lang}`, { lang, setup: (st) => { st.fate = (p, n, q) => (reading(p) && q.includes('sessions=1') ? 'drop' : 'ok'); } }, async (o) => {
    await o.b.evaluate(() => { window.__w.off = true; dispatchEvent(new Event('offline')); });
    await o.until(() => window.__w.bars.length, null, 9000); await sleep(300);
    o.is(`${lang}: no network, and nothing was ever read: the sentence has no second half`, L['phone.noNetworkNever'] || 'its words', await o.b.evaluate(() => document.querySelector('.demo-bar.off')?.textContent || ''));
  }]),
  ['signin', 'signin', {}, async (o) => {
    await o.settled(); await sleep(300);
    await o.hide(); await sleep(1000);
    o.st.fate = (p) => (p === '/api/health' ? 'ok' : 'refuse');
    const n = o.lists().length;
    await o.show();
    const lock = await o.until(() => !document.querySelector('.app .main') && !!document.querySelector('.auth-card') && Date.now() - window.__w.shown, null, 9000);
    o.is('a sign-in that ran out while the page was away: the lock screen at once, and no bar', [true, []], [!!lock && lock < 1500 ? true : lock, (await o.w()).bars.map(x => x.says)]);
    // The list as the app asks for it: proving a sign-in reads the same address without the sessions.
    await sleep(2000);
    o.is('...and the list is not asked for again after the refusal', ['refuse'], o.lists().slice(n).filter(r => r.q.includes('sessions=1')).map(r => r.fate));
  }],
];

try {
  const mine = RUN.filter(([k]) => !ONLY.length || ONLY.includes(k));
  if (!mine.length) throw new Error(`--only ${ONLY.join(',')} names no scenario`);
  const rows = mine.map(() => []);
  let next = 0;
  // Four at a time: most of this is waiting for the app's own clocks.
  await Promise.all(Array.from({ length: Math.min(4, mine.length) }, async () => { while (next < mine.length) { const i = next++, [, name, how, run] = mine[i]; rows[i] = await play(name, how, run); } }));
  for (const r of rows.flat()) console.log(r);
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { console.log('#SKIP' + US + 'the bar that says the computer is away' + US + 'no chrome to look in'); process.exit(0); }
  console.error(String((e && e.stack) || e)); process.exit(1);
}
process.exit(0);
