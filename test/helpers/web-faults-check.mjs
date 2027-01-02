#!/usr/bin/env node
// test/helpers/web-faults-check.mjs — a send nobody answers does not hold the rest, the Queue's windows have the head
// every other window has, and a read that failed is said in words with a way to ask again. The real client in a real
// browser against a server that counts.
//
//     node test/helpers/web-faults-check.mjs                     # one "name <US> want <US> got" row per check
//     node test/helpers/web-faults-check.mjs --only send,heads   # some of: send, queue, heads, unread, settings, fresh
//     node test/helpers/web-faults-check.mjs --web <dir>         # another built client (how each row was seen red)
//     node test/helpers/web-faults-check.mjs --shots <dir>       # pictures of what each row looked at
//
// A SEND'S ROWS READ WHAT ARRIVED, the server's own list, and what the page says about it. The client's three minutes
// are cut to a few seconds by its own timer, and nothing else about it is changed.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import { launch, sleep, opensWith } from '../../lib/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const ONLY = opt('--only').split(',').filter(Boolean);
const SHOTS = opt('--shots');
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const now = () => Math.floor(Date.now() / 1000);
const plain = (s) => String(s || '').replace(/^\[(?:voice|typed)\][^\n]*\n\n/, '').replace(/\s+/g, ' ').trim();
const LIMIT_MS = 2500;

async function server() {
  const card = (name) => ({ name, label: null, status: 'ready', folder: name, branch: 'main', agent: 'claude', pr: null, msg: '', age: 60, attached: false, sched: null, limit_at: null, lead: name === 'master', exited: false, parent: null, workers: null, sub_head: false });
  const st = {
    cards: { 'acme-api': [card('master'), card('api-fix')], 'acme-web': [card('master')] },
    convo: {}, items: [], sent: [], ledger: [],
    hang: () => '',          // (tool, nth) → 'before' or 'after' it takes effect, and no answer
    stuck: () => false,      // (path, query) → a read that is never answered
    fail: () => '',          // (path, query) → 'drop' (no answer at all) or a status
    hits: [],                // every read, as path?query
    held: [],                // sockets left open, ended with the server
    tries: {},
  };
  const json = (res, code, j) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify(j)); };
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, q = (k) => u.searchParams.get(k) || '';
    if (!p.startsWith('/api/')) {
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    const project = q('project'), to = `${project}/${q('session')}`;
    // A read answered when the scenario says, with what it says: [ms, body].
    const late = st.answer?.(p, u.search);
    if (late) { st.hits.push(p + u.search); return void setTimeout(() => json(res, 200, late[1]), late[0]); }
    if (p === '/api/verb') {
      let raw = '';
      req.on('data', c => { raw += c; });
      return req.on('end', () => {
        const { tool, args: a } = JSON.parse(raw);
        const nth = st.tries[tool] = (st.tries[tool] || 0) + 1, hung = st.hang(tool, nth);
        if (hung) st.held.push(req.socket);
        if (hung === 'before') return;
        if (tool === 'fleet_send') { const at = `${a.project}/${a.session}`; st.sent.push({ to: at, prompt: a.prompt }); (st.convo[at] ||= []).push({ ts: now(), role: 'user', text: a.prompt }); }
        else if (tool === 'fleet_ledger') st.ledger.push(a);
        if (hung) return;
        json(res, 200, { ok: true, text: 'ok' });
      });
    }
    st.hits.push(p + u.search);
    if (st.stuck(p, u.search)) { st.held.push(req.socket); return; }
    const bad = st.fail(p, u.search);
    if (bad === 'drop') return req.socket.destroy();
    if (bad) return json(res, Number(bad), { ok: false, text: '' });
    if (p === '/api/health') return json(res, 200, { ok: true, version: 'web-faults-check' });
    if (p === '/api/projects') return json(res, 200, { ok: true, jarvis_enabled: false, hosts: [{ key: 'vm', label: 'vm', online: true }],
      projects: Object.keys(st.cards).map(name => ({ name, profile: 'work', path: `/Users/you/gf-demo/${name}`, agent: null, model: null, sched: null, sessions: { need: 0, working: 0, parked: 0, total: st.cards[name].length }, session_list: st.cards[name].map(c => ({ name: c.name, status: c.status, ts: now() - 60, lead: c.lead })) })) });
    if (p === '/api/grid') return json(res, 200, { ok: true, project, profile: 'work', counts: {}, cards: st.cards[project] || [], free_worktrees: [] });
    if (p === '/api/settings') return json(res, 200, { global_nudge: false, sessions: {} });
    if (p === '/api/ui-mode') return json(res, 200, { ok: true, mode: 'ghostfleet', ask: false });
    if (p === '/api/waiting') return json(res, 200, { ok: true, items: st.items, away: [] });
    if (p === '/api/voice') return json(res, 200, { ok: true, voice: { ready: false, why: null, fix: null }, speak: { ready: false, why: null, fix: null }, machine: 'laptop' });
    if (p === '/api/pane') return json(res, 200, { ok: true, project, session: q('session'), scrollback: 0, at: now(), pane: '', prompt: null });
    if (p === '/api/session') { const all = st.convo[to] || []; return json(res, 200, { ok: true, session: q('session'), total: all.length, messages: all.slice(), next_before: null, queue: [] }); }
    if (p === '/api/audit') return json(res, 200, { ok: true, rows: [{ ts: now() - 60, client: 'this device', verb: 'fleet_send', project: 'acme-api', subject: 'api-fix', result: 'ran' }] });
    if (p === '/api/automations') return json(res, 200, { ok: true, automations: [], notices: [] });
    if (p === '/api/ghosts') return json(res, 200, { ok: true, project: 'ghosts', ghosts: [], conflict: 'no ghost here' });
    if (p === '/api/status') return json(res, 200, { ok: true, at: now(), rows: [], machines: [], totals: {} });
    if (p === '/api/shots') return json(res, 200, { ok: true, multi: false, groups: [], missing: [] });
    if (p === '/api/shots/run') return json(res, 200, { ok: true, run: { kind: 'stills', branch: 'docs-pass', project: 'acme-api', steps: [], verdict: {} } });
    return json(res, 404, { ok: false, text: 'not in the fake' });
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { st, base: `http://127.0.0.1:${s.address().port}`, close: () => { try { for (const x of st.held) x.destroy(); s.closeAllConnections?.(); s.close(); } catch {} } };
}

const init = (keep) => `(() => {
  try {
    sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'web-faults-token', exp: Date.now() / 1000 + 3600 }));
    ${opensWith(keep)}
  } catch {}
  const later = window.setTimeout;
  window.setTimeout = (f, ms, ...a) => later(f, ms >= 170000 && ms <= 190000 ? ${LIMIT_MS} : ms, ...a);
})();`;

let browser = null;
// One window and one server per scenario, one at a time. `on`: a server that is there already, and stays.
async function play(name, { size = [390, 844], lang = 'en', scheme = 'dark', keep = {}, at = '#/', setup = () => {}, on = null }, run) {
  const d = on || await server();
  setup(d.st);
  let target = '';
  try {
    ({ targetId: target } = await browser.call('Target.createTarget', { url: 'about:blank', newWindow: true }));
    const { sessionId } = await browser.call('Target.attachToTarget', { targetId: target, flatten: true });
    const b = browser.session(sessionId);
    for (const m of ['Page.enable', 'Runtime.enable']) await b.call(m);
    await b.call('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: size[0] < 900 });
    await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (name.startsWith('settings')) await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PUSHED });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: init({ 'gfw.lang': lang, 'gfw.rail': '0', 'gfw.asOpen': '0', 'gfw.voiceOut': 'false', ...keep }) });
    await b.call('Page.navigate', { url: `${d.base}/${at}` });
    const wait = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await sleep(50); } };
    const until = (fn, a, ms) => wait(() => b.evaluate(fn, a).catch(() => null), ms);
    if (!await until(() => !!document.querySelector('.app .main'), null, 20000)) { is(`${name}: the app opened`, true, false); return; }
    // A press where the thing is drawn, once it has stood still and takes a tap (ui.jsx useStill).
    const tap = async (sel, text = '', ms = 8000) => {
      let was = '';
      const at = await wait(async () => {
        const p = await b.evaluate(([s, w]) => { const n = [...document.querySelectorAll(s)].find(x => x.textContent.includes(w)); if (!n || n.getAttribute('aria-disabled') === 'true' || n.disabled) return null; n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, [sel, text]).catch(() => null);
        const same = p && String(p) === was; was = String(p); return same && p;
      }, ms);
      if (!at) return false;
      for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
      return true;
    };
    const say = async (text) => {
      if (!await until(() => { const n = document.querySelector('.console input'); n?.focus(); return !!n; })) return false;
      await b.call('Input.insertText', { text });
      await sleep(60);
      return b.evaluate(() => { document.querySelector('.console form').requestSubmit(); return true; });
    };
    const text = (sel) => b.evaluate((s) => [...document.querySelectorAll(s)].map(n => n.innerText).join(' | ').replace(/\s+/g, ' ').trim(), sel);
    const shot = async (file) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await sleep(250);
      const r = await b.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, `${file}.png`), Buffer.from(r.data, 'base64'));
    };
    await run({ b, st: d.st, wait, until, tap, say, text, shot });
  } catch (e) {
    is(`${name}: ran`, 'yes', `no: ${String((e && e.stack) || e).split('\n').slice(0, 2).join(' ')}`);
  } finally { if (target) await browser.call('Target.closeTarget', { targetId: target }).catch(() => {}); if (!on) d.close(); }
}

// ── 1. a send, a read before it, that is never answered ───────────────────────
const DESK = { size: [1280, 850], at: '#/p/acme-api', keep: { 'gfw.asOpen': '1', 'gfw.rail': '1' } };
const PHONE = { size: [390, 844], at: '#/p/acme-api', keep: { 'gfw.asOpen': '1' } };
const to = (st, words) => st.sent.filter(x => plain(x.prompt) === words).length;
const FIRST = 'check the invoice export', SECOND = 'tidy the release notes';
const rowOf = (o, words) => o.b.evaluate((w) => [...document.querySelectorAll('.rail .tk')].find(x => x.textContent.includes(w))?.innerText.replace(/\s+/g, ' ') || '', words);
const placeOf = (o, words) => o.tap('.rail .tk:has(.tk-places) .pchip', 'acme-api');

async function send() {
  for (const where of ['after', 'before']) {
    await play(`send ${where}`, { ...DESK, setup: (st) => { st.hang = (t, n) => (t === 'fleet_send' && n === 1 ? where : ''); } }, async (o) => {
      await o.say(FIRST);
      await o.wait(() => o.st.tries.fleet_send);
      await o.say(SECOND);
      await o.wait(() => to(o.st, SECOND), 12000);
      is(`a send with no answer (${where} it arrived): the next request still goes, once`, 1, to(o.st, SECOND));
      const said = await o.wait(async () => (await rowOf(o, FIRST)).includes('I do not know whether it reached acme-api') && rowOf(o, FIRST), 8000) || await rowOf(o, FIRST);
      is('...and its row says that it is not known whether it arrived', true, /I do not know whether it reached acme-api/.test(said) || said);
      await sleep(LIMIT_MS + 1500);
      is('...nothing is sent again by itself', [where === 'after' ? 1 : 0, 1], [to(o.st, FIRST), to(o.st, SECOND)]);
      await o.shot(`send-${where}-unknown`);
      const taken = await placeOf(o, FIRST);
      await o.wait(() => to(o.st, FIRST), 8000); await sleep(800);
      is(`...its place tapped again: the words are in the session ${where === 'after' ? 'already and are not sent twice' : 'once'}`, [true, 1], [!!taken, to(o.st, FIRST)]);
    });
  }
  await play('send calm', DESK, async (o) => {
    await o.say(FIRST); await o.say(SECOND);
    await o.wait(() => to(o.st, SECOND)); await sleep(LIMIT_MS + 1000);
    const list = await o.text('.rail');
    is('two requests that are answered go once each, and neither is called unknown', [1, 1, false], [to(o.st, FIRST), to(o.st, SECOND), /do not know/.test(list)]);
  });
  // The look before a second send is a read, and holds the row the same way.
  await play('send look', { ...DESK, setup: (st) => { st.hang = (t, n) => (t === 'fleet_send' && n === 1 ? 'after' : ''); } }, async (o) => {
    await o.say(FIRST);
    await o.wait(async () => (await rowOf(o, FIRST)).includes('I do not know'), 8000);
    o.st.stuck = (p) => p === '/api/session';
    await placeOf(o, FIRST);
    const said = await o.wait(async () => /was not sent again/.test(await rowOf(o, FIRST)), 10000);
    is('a look for it that is never answered sends nothing, and the row says so', [true, 1], [!!said, to(o.st, FIRST)]);
  });
  // ...and so does the read that says where a request goes.
  await play('send route', { ...DESK, at: '#/', setup: (st) => { st.cards = { 'acme-api': st.cards['acme-api'] }; } }, async (o) => {
    await sleep(1000);
    // Armed once the app is up, and only until the first request has asked.
    const before = o.st.hits.length;
    o.st.stuck = (p, s) => p === '/api/projects' && s === '?rollup=0';
    await o.say(FIRST);
    await o.wait(() => o.st.hits.slice(before).includes('/api/projects?rollup=0'));
    o.st.stuck = () => false;
    await o.say(SECOND);
    await o.wait(() => to(o.st, SECOND), 12000);
    is('a request whose place is never answered does not hold the next one', [0, 1], [to(o.st, FIRST), to(o.st, SECOND)]);
    is('...and it is said that it could not be placed', true, /could not decide where “check the invoice export” goes/.test(await o.text('.as-feed')) || await o.text('.as-feed'));
  });
  await play('send phone', { ...PHONE, setup: (st) => { st.hang = (t, n) => (t === 'fleet_send' && n === 1 ? 'after' : ''); } }, async (o) => {
    await o.say(FIRST); await o.wait(() => o.st.tries.fleet_send); await o.say(SECOND);
    await o.wait(() => to(o.st, SECOND), 12000);
    is('at a phone\'s width too: the next request goes, and the panel says the first is not known', [1, true], [to(o.st, SECOND), /I do not know whether it reached acme-api/.test(await o.text('.as-feed'))]);
    await o.shot('send-phone-390');
  });
}

// ── 2. the Queue's answer that is never answered ──────────────────────────────
const item = () => ({ project: 'acme-api', session: 'master', key: 'k21', id: '21', source: 'question', state: 'question', n: 1, text: 'Turn off the old routes?', options: [{ key: 'a', text: 'turn them off' }, { key: 'b', text: 'wait a month' }], recommended: 'a', reason: '', since: now() - 600, at: now() - 600 });
const OPT = '.foryou-choices button';
async function queue() {
  for (const where of ['after', 'before']) {
    for (const size of [[390, 844], [1280, 850]]) {
      await play(`queue ${where} ${size[0]}`, { size, at: '#/queue', setup: (st) => { st.items = [item()]; st.hang = (t, n) => (t === 'fleet_send' && n === 1 ? where : ''); } }, async (o) => {
        const w = `${size[0]}, no answer (${where} it arrived)`;
        await o.tap(OPT, 'turn them off');
        await o.wait(() => o.st.tries.fleet_send);
        const back = await o.until(() => !!document.querySelector('.foryou-card'), null, 9000);
        is(`${w}: the item comes back to the Queue`, true, !!back);
        is('...and it is said that the answer may not have arrived', true, /Could not confirm that your answer arrived: your computer isn't answering/.test(await o.text('.toasts')) || await o.text('.toasts'));
        await sleep(LIMIT_MS + 800);
        is('...nothing is sent again by itself, and nothing is marked', [where === 'after' ? 1 : 0, 0], [o.st.sent.length, o.st.ledger.length]);
        if (where === 'after' && size[0] === 390) await o.shot('queue-unknown-390');
        await o.tap(OPT, 'turn them off');
        await o.wait(() => o.st.ledger.length); await sleep(800);
        is('...given again: the session has it once, and the item is marked', [1, 1], [o.st.sent.length, o.st.ledger.length]);
      });
    }
  }
  await play('queue mark', { at: '#/queue', setup: (st) => { st.items = [item()]; st.hang = (t) => (t === 'fleet_ledger' ? 'before' : ''); } }, async (o) => {
    await o.tap(OPT, 'turn them off');
    await o.wait(() => o.st.sent.length);
    const said = await o.until(() => /could not be marked|not marked|Sent, but/i.test(document.querySelector('.toasts')?.textContent || ''), null, 9000);
    is('a mark that is never answered is said, and the answer went once', [true, 1], [!!said || await o.text('.toasts'), o.st.sent.length]);
  });
}

// ── 3. the head of a window opened from the Queue ─────────────────────────────
const head = (o) => o.until(() => { const h = document.querySelector('.modal > header'); if (!h) return null; const m = getComputedStyle(h.querySelector('h2')); return { h: Math.round(h.getBoundingClientRect().height), margin: `${m.marginTop} ${m.marginBottom}` }; });
async function heads() {
  for (const width of [390, 1280]) {
    for (const [from, at] of [['the Queue', '#/queue'], ["a project's Queue tab", '#/p/acme-api/queue']]) {
      for (const [win, label] of [['Reply', 'Reply'], ['Explain', 'Explain']]) {
        await play(`heads ${win} ${width}`, { size: [width, 844], at, setup: (st) => { st.items = [{ ...item(), explain: { text: 'The old routes are the ones nothing calls.', at: Date.now() } }]; } }, async (o) => {
          await o.tap('.foryou-actions button', label);
          const got = await head(o);
          // The same window where no page rule reaches it: the same node, moved out of the page.
          const bare = await o.b.evaluate(() => { const s = document.querySelector('.scrim'); document.body.appendChild(s); return Math.round(s.querySelector('.modal > header').getBoundingClientRect().height); });
          is(`${width}: the head of ${win} opened from ${from} is as high as with no page around it`, bare, got?.h);
          is('...its title has no margin of the page\'s', '0px 0px', got?.margin);
          await o.shot(`head-${win}-${from === 'the Queue' ? 'queue' : 'project'}-${width}`);
        });
      }
    }
  }
}

// ── 4. a read that failed ─────────────────────────────────────────────────────
const RAW = /Failed to fetch|HTTP \d{3}|\/api\/|NetworkError|Load failed/;
const PAGES = [
  ['Activity', '#/activity', (p) => p === '/api/audit', 'Could not read the activity'],
  ['paired machines', '#/settings', (p, s) => p === '/api/projects' && s === '?rollup=0', 'Could not read the paired machines'],
  ['Automations', '#/automations', (p) => p === '/api/automations', 'Could not read your automations'],
  ['Ghosts', '#/ghosts', (p) => p === '/api/ghosts', 'Could not read your ghosts'],
  ['a project\'s page', '#/p/acme-api', (p) => p === '/api/grid', 'Could not read acme-api\'s fleet'],
  ['the Queue', '#/queue', (p) => p === '/api/waiting', 'Could not read what waits on you'],
  ['Held', '#/held', (p) => p === '/api/waiting', 'Could not read what waits on you'],
  ['Reviews', '#/reviews', (p) => p === '/api/shots', 'Could not read the reviews'],
  ['a review', '#/reviews/-/work/r1', (p) => p === '/api/shots/run', 'Could not read this review'],
  ['Status', '#/status', (p) => p === '/api/status', 'Could not read the status of your projects'],
  ['Search', '#/search?q=a', (p) => p === '/api/grid', 'fleet'],
  ['Stacks', '#/stack-picker', (p) => p === '/api/grid', ['your sessions', 'fleet']],
];
// The errors that say something: a page can keep an empty one for later.
const alerts = (o) => o.b.evaluate(() => [...document.querySelectorAll('.main .err')].map(n => n.innerText.trim()).filter(Boolean).join(' | '));
// A PRESS THE BUTTON GOT. A panel above it can come in between the measuring of the button and the click (Settings
// reads each of its panels by itself), and the click then lands where the button was: 33 px of another panel. Nothing
// is read, and the row would say the button does nothing. Such a press is made again, as a person makes it.
async function press(o) {
  for (let i = 0; i < 4; i++) {
    await o.b.evaluate(() => { window.__got = false; document.addEventListener('click', (e) => { window.__got = !!e.target.closest('.unread button'); }, { capture: true, once: true }); });
    if (!await o.tap('.main .unread button', 'Try again', 1500)) return false;
    if (await o.b.evaluate(() => window.__got)) return true;
  }
  return false;
}
async function unread() {
  for (const [name, at, hit, what] of PAGES) {
    for (const [how, why, size, scheme] of [['drop', 'your computer isn\'t answering', [390, 844], 'dark'], ['502', 'the computer answered with an error', [1280, 850], 'light']]) {
      // The paired machines' read is the boot's probe too: it fails only once the app is up, and Settings opens then.
      const late = name === 'paired machines', fail = (p, s) => (hit(p, s) ? how : '');
      await play(`unread ${name} ${how}`, { size, scheme, at: late ? '#/' : at, setup: (st) => { if (!late) st.fail = fail; } }, async (o) => {
        if (late) { await sleep(1000); o.st.fail = fail; await o.b.evaluate((h) => { location.hash = h; }, at); }
        // Its own line, not the first one there: Settings has other reads, and on a slow runner one of theirs came first.
        const own = (s) => [what].flat().some(w => s.includes(w));
        await o.wait(async () => own(await alerts(o)), 9000);
        const said = await alerts(o);
        const plain = (own(said) && said.includes(why)) || said, raw = RAW.test(said) ? said : false;
        // An error's two go red together, for the words come from one function; no answer's do not.
        if (how === 'drop') { is(`${name}, no answer: it says what could not be read and why`, true, plain); is('...with no address, status or browser\'s words', false, raw); }
        else is(`${name}, an error answered: it says what could not be read and why, with no address, status or browser's words`, [true, false], [plain, raw]);
        await o.shot(`unread-${name.replace(/[^a-z]+/gi, '-')}-${size[0]}-${scheme}`);
        // The page asks again by itself too, seconds apart: the button's read is one that comes at once.
        const before = o.st.hits.length;
        const pressed = await press(o);
        const reads = () => o.st.hits.slice(before).filter(h => { const [p, s = ''] = h.split('?'); return hit(p, s ? `?${s}` : ''); }).length;
        const asked = pressed && await o.wait(reads, 900);
        o.st.fail = () => '';
        const again = await press(o);
        is(`${name}, ${how === 'drop' ? 'no answer' : 'an error answered'}: Try again asks for it again, and what it says goes once the read answers`, [true, true],
          [!!asked || (pressed ? 'the button got the press, and nothing was read in 900 ms' : 'the button never got a press'), !!again && !!(await o.until(() => !document.querySelector('.main .unread'), null, 3000))]);
      });
    }
  }
  await play('unread es', { lang: 'es', at: '#/activity', setup: (st) => { st.fail = (p) => (p === '/api/audit' ? 'drop' : ''); } }, async (o) => {
    await o.until(() => !!document.querySelector('.main .err'), null, 9000);
    is('in Spanish too', 'No se pudo leer la actividad: tu computadora no responde Intentar de nuevo', await o.text('.main .unread'));
    await o.shot('unread-es-390');
  });
}

// ── 4. Settings holds still ──────────────────────────────────────────────────
// Every control that can be pressed, seen each frame from the first one it is visible in: where it stands must not
// change unless something is pressed. Each late panel gets each delay, at both widths, with the lists that move a page most.
const PANELS = ['secrets', 'connect', 'push', 'hosts'], DELAYS = [200, 1000, 4000];
const some = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const answers = (n, delay) => (p, s) => {
  if (p === '/api/secrets') return [delay.secrets, { ok: true, pending: [], secrets: some(n, i => ({ name: `ACME_KEY_${i}`, session: 'api-fix', sock: 'cf-acme-api', at: Date.now() - 60000 })) }];
  if (p === '/api/connect/apps') return [delay.connect, { ok: true, clients: [{ id: 'acme', name: 'Acme', host_key: '' }], sms: [], tokens: some(n, i => ({ id: `t${i}`, name: `Acme app ${i}`, session: 'api-fix', project: 'acme-api', created: new Date().toISOString(), expired: false, approve_signin: { on: false } })) }];
  if (p === '/__push') return [delay.push, { on: n > 0 }];
  if (p === '/api/push/key') return [0, { ok: true, key: 'k', subscribed: true, devices: [] }];
  if (p === '/api/projects' && s === '?rollup=0' && delay.on) return [delay.hosts, { ok: true, projects: [], hosts: some(n, i => ({ key: `vm${i}`, label: `vm ${i}`, online: true })) }];
  return null;
};
// A browser that has notifications: its subscription is asked of the stand-in, which answers when it is told to.
const PUSHED = `(() => {
  const sub = { endpoint: 'https://push.example.com/acme', toJSON: () => ({ endpoint: 'https://push.example.com/acme', keys: {} }), unsubscribe: async () => true };
  Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
  const reg = { pushManager: { getSubscription: async () => ((await (await fetch('/__push' + '')).json()).on ? sub : null) } };
  Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
})();`;
const WATCH = () => {
  window.__moved = []; const first = new Map();
  const tick = () => {
    const main = document.querySelector('.main'), body = document.querySelector('.settings-body');
    if (body) {
      const seen = new Map();
      for (const n of document.querySelectorAll('.settings-body button, .settings-body input, .settings-body a[href], .settings-index button')) {
        const box = n.matches('input[type="checkbox"]') ? n.closest('.switch') || n : n;
        if (getComputedStyle(n).visibility === 'hidden' || !box.getClientRects().length) continue;
        const r = box.getBoundingClientRect(), panel = n.closest('section')?.querySelector('h2')?.textContent.trim() || 'index';
        const name = `${panel}: ${(n.getAttribute('aria-label') || n.textContent || n.closest('.set-row, .row-item')?.textContent || n.type || n.tagName).replace(/\s+/g, ' ').trim().slice(0, 40)}`;
        const k = `${name} #${seen.set(name, (seen.get(name) || 0) + 1).get(name)}`;
        const at = [Math.round(r.left), Math.round(r.top + main.scrollTop)];
        const was = first.get(k);
        if (!was) first.set(k, at);
        else if ((Math.abs(was[0] - at[0]) > 1 || Math.abs(was[1] - at[1]) > 1) && !window.__moved.some(m => m.startsWith(k))) window.__moved.push(`${k} ${at[0] - was[0]},${at[1] - was[1]}`);
      }
    }
    requestAnimationFrame(tick);
  };
  tick();
};
const WORDS = { en: { reading: 'Still loading…', secrets: '6 saved secrets', none: 'No saved secrets', show: 'Show' } };
const room = (size, n, delay, name, run, lang = 'en') => play(name, { size, lang, at: '#/', setup: () => {} }, async (o) => {
  // The first page has read what it needs, the app's own ask for the paired machines with it: what Settings reads comes after.
  await o.wait(() => ['/api/projects?rollup=0', '/api/secrets', '/api/asks'].every(x => o.st.hits.includes(x)));
  o.st.answer = answers(n, delay);
  delay.on = true;
  await o.b.evaluate(WATCH);
  await o.b.evaluate(() => { location.hash = '#/settings'; });
  await run(o);
});
async function settings() {
  for (const size of [[390, 844], [1280, 850]]) {
    for (let k = 0, n = 6; k < DELAYS.length; k++) {
      const delay = Object.fromEntries(PANELS.map((x, i) => [x, DELAYS[(i + k) % DELAYS.length]]));
      await room(size, n, delay, `settings ${size[0]} ${n} ${k}`, async (o) => {
        await sleep(Math.max(...PANELS.map(x => delay[x])) + 900);
        const moved = await o.b.evaluate(() => window.__moved);
        is(`${size[0]}, lists of ${n}, ${PANELS.map(x => `${x} ${delay[x] / 1000} s`).join(', ')}: no control moves without a press`, [], moved.slice(0, 4));
      });
    }
    {
      const lang = 'en', W = WORDS[lang];
      for (const n of [6, 0]) {
        const delay = { secrets: 5000, connect: 200, push: 200, hosts: 200 };
        await room(size, n, delay, `settings late ${size[0]} ${lang} ${n}`, async (o) => {
          const tag = `${size[0]}-${lang}-${n}`;
          await sleep(500);
          is(`${size[0]} ${lang}, at 0.5 s: nothing under the panel being read is drawn`, false, await o.b.evaluate(() => [...document.querySelectorAll('.settings-body > [data-reading] ~ *, .settings-body > [data-reading] ~ * *')].some(x => getComputedStyle(x).visibility !== 'hidden') || !document.querySelector('.settings-body > [data-reading]')));
          await o.shot(`room-${tag}-half`);
          await sleep(3000);
          is(`${size[0]} ${lang}, at 3.5 s: the panel still unanswered says it is still reading`, W.reading, await o.b.evaluate(() => document.querySelector('.late-read')?.innerText.trim() || ''));
          await o.shot(`room-${tag}-late`);
          await o.until((reading) => { const x = document.querySelector('.late-read')?.innerText.trim(); return !!x && x !== reading; }, W.reading);
          await sleep(200);          // and what came with the line stands still
          const said = await o.b.evaluate(() => document.querySelector('.late-read')?.innerText.replace(/\s+/g, ' ').trim() || '');
          is(`${size[0]} ${lang}, its answer of ${n}: the line says ${n ? 'how many, with a button' : 'there are none, with no button'}`, n ? `${W.secrets} ${W.show}` : W.none, said);
          is(`${size[0]} ${lang}, ...and no control has moved`, [], (await o.b.evaluate(() => window.__moved)).slice(0, 4));
          if (n) {
            await o.tap('.late-read button', W.show);
            is(`${size[0]} ${lang}, Show unfolds the list`, 6, await o.until(() => document.querySelectorAll('.secret-row').length, null, 3000));
            await o.shot(`room-${tag}-shown`);
          }
        }, lang);
      }
    }
    // Back again: what was read is there at once, with every read held.
    const delay = { secrets: 200, connect: 200, push: 200, hosts: 200 };
    await room(size, 1, delay, `settings back ${size[0]}`, async (o) => {
      await sleep(1500);
      await o.b.evaluate(() => { location.hash = '#/'; });
      await sleep(300);
      for (const x of PANELS) delay[x] = 9000;
      await o.b.evaluate(() => { location.hash = '#/settings'; });
      await sleep(400);
      is(`${size[0]}, back in Settings: what was read is shown at once`, [1, 0, false], await o.b.evaluate(() => [document.querySelectorAll('.secret-row').length, document.querySelectorAll('.late-read, .settings-body > [data-reading]').length, getComputedStyle(document.querySelector('.settings-body > section:last-child')).visibility === 'hidden']));
    });
    // "No app is set up" is said only when nothing is listed, and its command waits under How?.
    for (const [what, got, want] of [['no app and none registered', {}, true], ['an app connected', { tokens: [{ id: 't1', name: 'Acme app', session: 'api-fix', project: 'acme-api', created: new Date().toISOString(), approve_signin: { on: false } }] }, false],
      ['a paired computer that did not answer', { offline: ['vm'] }, false]]) {
      await play(`settings apps ${size[0]} ${what}`, { size, at: '#/', setup: () => {} }, async (o) => {
        await sleep(1000);
        o.st.answer = (p) => (p === '/api/connect/apps' ? [0, { ok: true, clients: [], tokens: [], sms: [], offline: [], ...got }] : null);
        await o.b.evaluate(() => { location.hash = '#/settings'; });
        await o.until(() => !document.querySelector('[data-reading]') && !!document.querySelector('.settings-body'), null, 9000);
        await sleep(400);
        const seen = () => o.b.evaluate(() => { const s = [...document.querySelectorAll('.settings-body > section')].find(x => x.querySelector('h2')?.textContent.includes('Connected apps')); s?.scrollIntoView(); return [!!s?.querySelector('.connect-none'), /fleet-connect/.test(s?.innerText || '')]; });
        is(`${size[0]}, ${what}: ${want ? 'it says no app is set up, with no command in sight' : 'it does not say that no app is set up'}`, [want, false], await seen());
        if (want) {
          await o.shot(`apps-none-${size[0]}`);
          await o.tap('.connect-how summary', 'How?');
          await sleep(300);
          is(`${size[0]}, How? shows the command`, [true, true], await seen());
          await o.shot(`apps-how-${size[0]}`);
        }
      });
    }
    // A key for texts is not an app: the line counts it apart, and says nothing of apps where there are only keys.
    for (const [lang, apps, keys, want] of [['en', 2, 1, '2 connected apps, 1 key for texts Show'], ['en', 0, 2, '2 keys for texts Show'], ['es', 0, 1, '1 clave para SMS Ver']]) {
      await play(`settings keys ${size[0]} ${lang} ${apps} ${keys}`, { size, lang, at: '#/', setup: () => {} }, async (o) => {
        await sleep(1000);
        o.st.answer = (p) => (p === '/api/connect/apps' ? [3600, { ok: true, clients: [], offline: [],
          tokens: some(apps, i => ({ id: `t${i}`, name: `Acme app ${i}`, session: 'api-fix', project: 'acme-api', created: new Date().toISOString(), approve_signin: { on: false } })),
          sms: some(keys, i => ({ id: `sm_${i}`, kind: 'sms', created: new Date().toISOString(), host: 'this machine', host_key: '' })) }] : null);
        await o.b.evaluate(() => { location.hash = '#/settings'; });
        // The words come with the answer, 3.6 s on; until then the line says that it is still being read.
        await o.until((reading) => { const x = [...document.querySelectorAll('.late-read')].map(n => n.innerText.trim()); return x.length > 0 && !x.includes(reading); }, lang === 'es' ? 'Sigue cargando…' : WORDS.en.reading);
        is(`${size[0]} ${lang}, ${apps} apps and ${keys} keys for texts, after 3 s`, want, await o.b.evaluate(() => [...document.querySelectorAll('.late-read')].map(x => x.innerText.replace(/\s+/g, ' ').trim()).join(' | ')));
      });
    }
    // A link to the SMS sheet while the page above is being read.
    await play(`settings sms ${size[0]}`, { size, at: '#/', setup: () => {} }, async (o) => {
      await sleep(1000);
      o.st.answer = answers(1, { secrets: 2500, connect: 2500, push: 200, hosts: 200, on: true });
      await o.b.evaluate(() => { location.hash = '#/settings/sms'; });
      await sleep(900);
      is(`${size[0]}, a link to the SMS codes sheet opens it in sight, with the panels above still being read`, 'visible', await o.b.evaluate(() => { const x = document.querySelector('.settings-body .scrim h2, .scrim h2'); return x ? getComputedStyle(x).visibility : 'no sheet'; }));
    });
    // The index names a panel that is not there to see yet, and lands on it when it is.
    if (size[0] >= 900) await room(size, 6, { secrets: 1500, connect: 1500, push: 200, hosts: 200 }, 'settings index', async (o) => {
      await sleep(400);
      await o.tap('.settings-index button', 'About');
      // Waited for, and then still there: the reads and the smooth scroll take as long as the runner does,
      // and a fixed 2.2 s was once not enough. A page that lands and is pushed away again is red here too.
      const landed = () => o.b.evaluate(() => { const p = [...document.querySelectorAll('.settings-body > section')].at(-1), r = p.getBoundingClientRect(); return getComputedStyle(p).visibility === 'visible' && r.top >= 0 && r.top < innerHeight; });
      await o.wait(landed, 9000);
      await sleep(700);
      is('the index, pressed for a panel not yet drawn, lands on it when it is', true, await landed());
    });
  }
}

// ── 5. a scenario has its own settings, whatever address it is given ─────────
// The system hands out a port that an earlier scenario had, now and then: here both have the one server.
async function fresh() {
  const on = await server(), lang = (o) => o.b.evaluate(() => [document.documentElement.lang, localStorage.getItem('gfw.rail')]);
  await play('fresh, the first', { on, lang: 'en', keep: { 'gfw.rail': '1' } }, async (o) => { is('a scenario opens with its own language and settings', ['en', '1'], await lang(o)); });
  await play('fresh, the second', { on, lang: 'es' }, async (o) => {
    is('...and so does the next one at the same address', ['es', '0'], await lang(o));
    await o.b.evaluate(() => { localStorage.setItem('gfw.lang', 'en'); window.__old = true; location.reload(); return null; });
    await o.until(() => !window.__old && !!document.querySelector('.app .main'), null, 20000);
    is('...whose reload keeps what was stored since', ['en', '0'], await lang(o));
  });
  on.close();
}
const RUN = { send, queue, heads, unread, settings, fresh };
try {
  browser = await launch({ width: 390, height: 844, scale: 1, args: ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'] });
  for (const [k, f] of Object.entries(RUN)) if (!ONLY.length || ONLY.includes(k)) await f();
  await browser.close();
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { console.log('#SKIP' + US + 'the web client\'s three faults' + US + 'no chrome to look in'); process.exit(0); }
  if (browser) await browser.close();
  console.error(String((e && e.stack) || e)); process.exit(1);
}
process.exit(0);
