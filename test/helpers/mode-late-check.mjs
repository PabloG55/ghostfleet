#!/usr/bin/env node
// test/helpers/mode-late-check.mjs — the first three reads of a launch, late: is there a fleet behind this page at all
// (web/api.js found), is the sign-in it holds still good (web/src/phone.jsx), and which app does the person use
// (web/ui/mode.jsx). Without the first two there is nothing to show: after a few seconds the page says the computer isn't
// answering, with Try again, and nothing but an answer opens the app, the lock or the demo. Without the third the app opens
// all the same, as this browser showed it last and else in Ghosts, and the server is asked until it says. The real client
// in a real browser, at 390 and at 1280, in English and in Spanish, against a server that answers those reads when told to.
//
//     node test/helpers/mode-late-check.mjs                  # one "name <US> want <US> got" row per check
//     node test/helpers/mode-late-check.mjs --web <dir>      # another built client (how each row was seen red)
//     node test/helpers/mode-late-check.mjs --shots <dir>    # a picture of the card in each width and language
//     node test/helpers/mode-late-check.mjs --only signin    # some of: health, signin, mode (with commas)
//
// THE PAGE WRITES DOWN EVERY STATE IT DRAWS, in order, from the moment the read goes out: `empty`, `wait` (the lock's card
// with nothing to press yet), `said` (the sentence), `lock` (the sign-in), `demo` (demo data, its door or its app),
// `ghosts` or `fleet` (which app is on the screen). So a `fleet` nobody's answer and nobody's last
// visit stands behind is seen however short it was, and `said` on an ordinary start is a sentence that flashed. The
// client's times are its own, and are measured against a timer of the page's, started with the read: a machine that is
// late is late for both.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import { launch, sleep, bypassWorker } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const SHOTS = opt('--shots');
const ONLY = opt('--only').split(',').filter(Boolean), wants = (part) => !ONLY.length || ONLY.includes(part);
const MODE = '/api/ui-mode', SIGNIN = '/api/projects', HEALTH = '/api/health';
const US = '\x1f';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// `plan` is what the first read of a path, the second and so on get: a number of ms, 'never', { drop: ms }, the connection
// ended with no answer, { code }, that refusal, or a promise, answered when it is kept and with a 401 when it is kept with
// one. Past the plan's end a read is answered at once. `mode` is what the person's choice is, and `made` counts the ghosts
// asked for. `signed`: a server that wants a sign-in, and has `out` once it has said 401. A read of HEALTH may also be
// answered with a page (`html`), `most` is how many of those were out at once, and `demo` counts the demo's files read.
async function server() {
  const st = { plan: {}, reads: {}, hits: [], held: [], mode: 'ghosts', page: 0, made: 0, signed: false, out: false, now: 0, most: 0, demo: 0 };
  const json = (res, code, j) => { if (res.destroyed) return; res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify(j)); };
  const s = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (!p.startsWith('/api/')) {
      if (p.startsWith('/fixtures/') && !/sw\.js/.test(req.headers.referer || '')) st.demo++;
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    if (p === HEALTH) {
      const reads = st.reads[p] ||= [], how = st.plan[p]?.[reads.length] ?? 0, page = st.page;
      reads.push(Date.now());
      st.now++;
      req.socket.once('close', () => { if (page === st.page) st.now--; });
      setTimeout(() => { if (page === st.page) st.most = Math.max(st.most, st.now); }, 300);   // one given up for this one has closed by then
      if (how === 'never') return void st.held.push(req.socket);
      if (how.drop != null) return void setTimeout(() => req.socket.destroy(), how.drop);
      if (how.html) { res.writeHead(how.html, { 'content-type': 'text/html', connection: 'close' }); return res.end('<!doctype html><title>x</title>'); }
      return void setTimeout(() => json(res, 200, { ok: true, version: 'mode-late-check', local_trust: !st.signed }), how);
    }
    if (p === '/api/auth/challenge') return json(res, 200, { ok: true, challenge: 'AAAAAAAAAAAAAAAAAAAAAA', rp_id: 'localhost', allow: [], ttl: 300 });
    st.hits.push(p);
    const bye = () => { st.out = true; json(res, 401, { ok: false, text: '' }); };
    if (st.signed && (st.out || req.headers.authorization !== 'Bearer held')) return json(res, 401, { ok: false, text: '' });
    if (p === MODE && req.method === 'POST') {
      let body = ''; req.on('data', d => { body += d; });
      return void req.on('end', () => { st.mode = JSON.parse(body).mode; json(res, 200, { ok: true, mode: st.mode }); });
    }
    if (p === '/api/ghosts/setup') { if (String(req.headers.referer).endsWith(`?n=${st.page}`)) st.made++; return json(res, 503, { ok: false, text: 'not here' }); }
    const says = {
      [MODE]: { ok: true, mode: st.mode, chosen: true },
      [SIGNIN]: { ok: true, jarvis_enabled: false, hosts: [], projects: [
        { name: 'acme-api', profile: 'work', path: '/Users/you/gf-demo/acme-api', agent: null, model: null, sched: null, sessions: { need: 0, working: 0, parked: 0, total: 1 } }] },
    }[p];
    if (says) {
      const reads = st.reads[p] ||= [], how = st.plan[p]?.[reads.length] ?? 0;
      reads.push(Date.now());
      if (how === 'never') return void st.held.push(req.socket);
      if (how.drop != null) return void setTimeout(() => req.socket.destroy(), how.drop);
      if (how.code) return json(res, how.code, { ok: false, text: '' });
      const answer = (code) => (code === 401 ? bye() : json(res, 200, says));
      return void (how.then ? how.then(answer) : setTimeout(answer, how));
    }
    if (p === '/api/automations') return json(res, 200, { ok: true, automations: [], fleet: [] });
    if (p === '/api/ghosts') return json(res, 200, { ok: true, project: 'ghosts', ghosts: [] });
    json(res, 404, { ok: false, text: '' });
  });
  const listen = (port) => new Promise(r => s.listen(port, '127.0.0.1', r));
  await listen(0);
  const { port } = s.address(), close = () => { for (const k of st.held) k.destroy(); s.close(); s.closeAllConnections?.(); };
  return { st, base: `http://localhost:${port}`, close, back: () => listen(port) };
}

// `held`: the page opens with a sign-in and a passkey of its own, as after a reload; `key`: with the passkey alone. Every
// face asked for is counted, and none is given.
// `fresh`: a browser that has never been here. `at`: the server this app was pointed at, when it was.
// `clock`: the read the client's few seconds are counted from.
const PAGE = (lang, first, { held, key = held, fresh, at = '', clock = first }) => `(() => {
  if (${fresh}) localStorage.clear();
  localStorage.setItem('gfw.lang', ${JSON.stringify(lang)});
  sessionStorage.clear(); localStorage.removeItem('gf.cred:' + location.origin);
  if (${held}) sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'held', exp: Math.floor(Date.now() / 1000) + 600 }));
  if (${key}) localStorage.setItem('gf.cred:' + location.origin, 'AAAA');
  if (${JSON.stringify(at)}) localStorage.setItem('gf.base', ${JSON.stringify(at)});
  window.__stored = () => sessionStorage.getItem('gf.session:' + location.origin);
  window.__was = window.__stored(); window.__faces = 0;
  if (navigator.credentials) navigator.credentials.get = () => { window.__faces++; return new Promise(() => {}); };
  const seen = window.__seen = [], real = window.fetch;
  window.fetch = (u, ...a) => {
    if (!window.__clock && String(u?.url || u).includes('${clock}')) { window.__clock = Date.now(); setTimeout(() => { window.__five = Date.now(); }, 5000); }
    if (!window.__asked && String(u?.url || u).includes('${first}')) { window.__asked = Date.now(); if (${first !== HEALTH}) look(); }
    return real(u, ...a);
  };
  const look = () => {
    if (!window.__asked) return;
    const app = document.querySelector('.app .main');
    const door = document.querySelector('.auth .gate-notes');
    const s = document.querySelector('.gate-notes .warn.small, .demo-bar:not(.off)') ? 'demo'
      : app ? (document.querySelector('.topbar .brand b')?.textContent === 'Ghosts' ? 'ghosts' : 'fleet')
      : document.querySelector('.auth .unread .err') ? 'said' : door ? (document.querySelector('.auth .stack') ? 'lock' : 'wait') : 'empty';
    if (s !== seen.at(-1)?.s) seen.push({ s, at: Date.now() });
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

async function look(w, h) {
  const rows = [], is = (name, want, got) => rows.push(`${w} · ${name}` + US + JSON.stringify(want) + US + JSON.stringify(got));
  const srv = await server(), { st } = srv;
  let b;
  try { b = await launch({ width: w, height: h, scale: 1, mobile: w < 500 }); }
  catch (e) { srv.close(); if (/no chrome/i.test(String(e && e.message))) return null; throw e; }
  try {
    // Past the client's worker, which would answer for its files.
    await bypassWorker(b);
    const ev = (fn, ...a) => b.evaluate(fn, ...a);
    const until = async (cond, ms) => { const t0 = Date.now(); let v = await cond(); while (!v && Date.now() - t0 < ms) { await sleep(60); v = await cond(); } return v; };
    const states = () => ev(() => window.__seen.map(x => x.s));
    // As drawn; when that is not what was wanted, with the second each came at. Nothing is written down before the read
    // the row is about has gone out, so a page that never asked says what it shows instead: an empty list was once taken
    // for an empty page, and it was the lock.
    const timed = () => ev(() => (window.__asked ? window.__seen.map(x => `${x.s} at ${((x.at - window.__asked) / 1000).toFixed(1)} s`)
      : [`never asked; on the screen: ${document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 120) || 'nothing'}`]));
    const drew = async (want) => { const got = await states(); return JSON.stringify(got) === JSON.stringify(want) ? got : timed(); };
    // The same for a start that is answered in good time: a machine so slow that the few seconds were over all the same
    // may have the sentence, once they were. A runner was, and the row was red for it.
    const calm = async (want) => {
      const got = await ev(() => window.__seen.filter(x => !(x.s === 'said' && window.__five && x.at >= window.__five - 300)).map(x => x.s).filter((s, i, a) => s !== a[i - 1]));
      return JSON.stringify(got) === JSON.stringify(want) ? got : timed();
    };
    const now = async (s, ms) => !!await until(async () => (await states()).at(-1) === s, ms);
    const card = () => ev(() => {
      const u = document.querySelector('.auth .unread'), p = u?.querySelector('.err'), x = u?.querySelector('.btn'), c = document.querySelector('.auth-card');
      if (!u || !x) return null;
      const r = c.getBoundingClientRect(), q = x.getBoundingClientRect();
      return { says: p.textContent, button: x.textContent.trim(), off: x.disabled, tall: Math.round(q.height), sideways: document.documentElement.scrollWidth > innerWidth,
        inside: r.left >= 0 && r.right <= innerWidth && [p, x].every(e => { const k = e.getBoundingClientRect(); return k.left >= r.left && k.right <= r.right + 0.5 && k.bottom <= r.bottom; }) };
    });
    const press = () => ev(() => { document.querySelector('.auth .unread .btn')?.click(); return null; });
    let script = null, n = 0;
    const reads = (p = MODE) => (st.reads[p] || []).length;
    // The clock's 8 s from the first read, then the answer.
    const at8 = async (p, answer, code) => { await sleep(Math.max(0, (st.reads[p]?.[0] || 0) + 8000 - Date.now())); answer(code); };
    const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };
    const all = ['empty', 'said', 'ghosts'];
    // `health`: what the first answer of all does, and `who` opens the page: 'held' (a sign-in), 'key' (a passkey alone, and
    // the server wants a sign-in), 'desk' (the computer itself, which asks for none, with a passkey of its own) .
    const open = async (lang, plan, signin, { mode = 'ghosts', fresh = true, at = '/', health, who = signin ? 'held' : '', base = '' } = {}) => {
      const first = health ? HEALTH : signin ? SIGNIN : MODE;
      if (script) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
      ({ identifier: script } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE(lang, first,
        { held: who === 'held', key: !!who, fresh, at: base, clock: signin ? HEALTH : first }) }));
      st.plan = { [MODE]: plan, [SIGNIN]: signin, [HEALTH]: health }; st.reads = {}; st.hits = []; st.mode = mode; st.page = ++n; st.made = 0;
      st.signed = who === 'held' || who === 'key'; st.out = false; st.now = st.most = st.demo = 0;
      await b.call('Page.navigate', { url: `${srv.base}/?n=${n}#${at}` });
      await until(() => reads(first) > 0, 15000);
    };
    const when = async (state = 'said') => {
      await until(() => ev(() => !!window.__five), 15000);
      const [said, five, asked] = await ev((x) => [window.__seen.find(k => k.s === x)?.at || 0, window.__five, window.__asked], state);
      return said && Math.abs(said - five) < 1000 ? 'about 5 s' : said ? `${(said - asked) / 1000} s, where 5 s took ${(five - asked) / 1000}` : 'never';
    };

    // WHICH APP. `there` is the address the page has kept, and `ghost` whether its first ghost was made for somebody.
    const there = () => ev(() => location.hash);
    if (wants('mode')) for (const lang of ['en', 'es']) {
      const at = `${lang} · `, promise = () => { let keep; return [new Promise(ok => { keep = ok; }), keep]; };
      await open(lang, [1000]);
      await now('ghosts', 8000);
      is(`${at}answered after 1 s: the app, and nothing before it`, ['empty', 'ghosts'], await drew(['empty', 'ghosts']));

      // Somebody who uses Ghostfleet, on a browser that has never been here, sent to a project by a link.
      let [whole, answer] = promise();
      await open(lang, [whole, 'never'], null, { mode: 'ghostfleet', at: '/p/acme-api' });
      await now('ghosts', 15000);
      is(`${at}no answer, and never here before: after a few seconds Ghosts, not the whole app and not a card`, [['empty', 'ghosts'], 'about 5 s'], [await drew(['empty', 'ghosts']), await when('ghosts')]);
      await shot(`guess-${w}-${lang}`);
      await at8(MODE, answer);
      await now('fleet', 6000);
      is(`${at}...the answer, when it comes, is the app: Ghostfleet, at the address that was asked for, and no ghost made meanwhile`,
        [['empty', 'ghosts', 'fleet'], '#/p/acme-api', 0], [await drew(['empty', 'ghosts', 'fleet']), await there(), st.made]);

      // The same browser again: Ghostfleet is what it showed last. The person has since switched to Ghosts, somewhere else.
      [whole, answer] = promise();
      await open(lang, [whole, 'never'], null, { fresh: false });
      await now('fleet', 15000);
      is(`${at}no answer, and Ghostfleet was here last: Ghostfleet`, [['empty', 'fleet'], 'about 5 s'], [await drew(['empty', 'fleet']), await when('fleet')]);
      await at8(MODE, answer);
      await now('ghosts', 6000);
      await until(async () => await there() === '#/ghosts', 3000);      // written a moment after it is drawn
      is(`${at}...and the answer is the app here too`, [['empty', 'fleet', 'ghosts'], '#/ghosts'], [await drew(['empty', 'fleet', 'ghosts']), await there()]);

      // Read once more with no answer at all: what the server said last is what is kept, and not what was drawn on a guess.
      await open(lang, [{ drop: 50 }, 0], null, { fresh: false });
      await now('ghosts', 4000);
      is(`${at}a read that fails: the app at once, as it was here last`, [['empty', 'ghosts'], 1], [await drew(['empty', 'ghosts']), reads()]);
      if (lang !== 'en') continue;

      await open(lang, [{ code: 500 }, { drop: 50 }, 0], null, { mode: 'ghostfleet' });
      await now('ghosts', 4000);
      is(`${at}a server that fails, and never here before: Ghosts at once`, [['empty', 'ghosts'], 1], [await drew(['empty', 'ghosts']), reads()]);
      await now('fleet', 14000);
      is(`${at}...asked again by itself until it says`, [['empty', 'ghosts', 'fleet'], 3], [await drew(['empty', 'ghosts', 'fleet']), reads()]);

      await open(lang, [{ code: 404 }], null, {});
      await now('fleet', 4000); await sleep(5500);
      is(`${at}a server from before there was a choice has no Ghosts: Ghostfleet, and that is an answer`, [['empty', 'fleet'], 1], [await drew(['empty', 'fleet']), reads()]);

      // Never answered: two are out and no more. Then the person switches, and the first read, from before it, comes in.
      [whole, answer] = promise();
      await open(lang, [whole, 'never', 'never'], null, { at: '/settings' });
      await now('ghosts', 15000); await sleep(6000);
      is(`${at}never answered: two reads out at most`, 2, reads());
      await ev((x) => { [...document.querySelectorAll('.seg [role=radio]')].find(o => o.textContent.trim() === x)?.click(); return null; }, en['mode.ghostfleet']);
      await now('fleet', 4000);
      st.mode = 'ghosts'; answer(); await sleep(800);
      is(`${at}...a switch made meanwhile stands, whatever a read from before it says`, ['empty', 'ghosts', 'fleet'], await drew(['empty', 'ghosts', 'fleet']));
    }

    // THE SIGN-IN THIS PAGE HOLDS, asked about first of all. Silence changes what is shown and nothing else.
    const kept = () => ev(() => [window.__stored() === window.__was, window.__faces]);
    if (wants('signin')) {
      const [lang, words] = w < 500 ? ['es', es] : ['en', en], at = `${lang} · a held sign-in, `;
      const promise = () => { let keep; return [new Promise(ok => { keep = ok; }), keep]; };

      await open(lang, [], [1000]);
      await now('ghosts', 30000);   // what was drawn is asked, not how soon
      is(`${at}answered after 1 s: the app, and no sentence before it`, ['empty', 'ghosts'], await calm(['empty', 'ghosts']));

      // Good after 8 s, and the app's own first read as slow behind it.
      let [good, answer] = promise(), [mode, open2] = promise();
      await open(lang, [mode], [good]);
      await now('said', 15000);
      const c = await card();
      is(`${at}not answered: the page says so after a few seconds, with Try again`, ['about 5 s', words['phone.offlineNever'], words['phone.retry'], false, true, false], [await when(), c?.says, c?.button, c?.off, c?.inside, c?.sideways]);
      await shot(`signin-${w}-${lang}`);
      await ev(() => { const x = document.querySelector('.auth-card'); if (x) { x.__same = true; x.querySelector('.unread .btn')?.focus(); } return null; });
      await at8(SIGNIN, answer);
      await until(() => reads() === 1, 6000); await sleep(1500);
      is(`${at}good after 8 s, and the next read as slow: the same card stays, the focus on its button`, [['empty', 'said'], 1, true, true],
        [await drew(['empty', 'said']), reads(), ...await ev(() => [document.querySelector('.auth-card')?.__same === true, !!document.activeElement?.closest('.unread')])]);
      open2(); await now('ghosts', 6000);
      is(`${at}...and that one answered, the app opens by itself; no face was asked for`, [all, [true, 0]], [await drew(all), await kept()]);

      let [no, refuse] = promise();
      await open(lang, [], [no]);
      await now('said', 15000);
      await at8(SIGNIN, refuse, 401);
      await now('lock', 6000);
      await until(() => ev(() => window.__faces > 0), 5000);
      is(`${at}refused after 8 s: the sign-in, as it is when that is said at once`, [['empty', 'said', 'lock'], [false, 1]], [await drew(['empty', 'said', 'lock']), await kept()]);

      // The second try ends with no answer, the third is good; the first is never answered.
      await open(lang, [], ['never', { drop: 50 }, 0]);
      const before = await until(async () => reads(SIGNIN) && [...new Set(st.hits)].sort(), 4000);
      await now('said', 15000);
      await sleep(4000);
      is(`${at}never answered: the sentence stays, the sign-in as it was, no face asked for and nothing else read`, ['said', [true, 0], 1, before], [(await states()).at(-1), await kept(), reads(SIGNIN), [...new Set(st.hits)].sort()]);
      await press();
      await until(() => reads(SIGNIN) === 2, 4000);
      await until(async () => (await card())?.off === false, 9000);
      is(`${at}...Try again asks anew with the first still out; no answer to it changes nothing`, [2, 'said', [true, 0]], [reads(SIGNIN), (await states()).at(-1), await kept()]);
      await press();
      await now('ghosts', 6000);
      is(`${at}...one that is good opens the app`, [all, [true, 0]], [await drew(all), await kept()]);

      // The request given up by the browser, once it is said: asked again by itself.
      await open(lang, [], [{ drop: 7000 }]);
      await now('ghosts', 16000);
      is(`${at}ended with no answer once that is said: asked again by itself, not taken for signed out`, [all, [true, 0]], [await drew(all), await kept()]);

      // WHAT THE TAB HAS STORED IS NOT THIS PAGE'S TO THROW AWAY, when it was let in without one: the computer itself, until
      // its server wants a sign-in. A page just left had its last reads refused so, once the next one had started, and that
      // one's sign-in was gone before it was looked at. Here one page is both. Then the other way: locked by hand, it goes.
      await open(lang, [], null);
      await now('ghosts', 15000);
      await ev(() => { sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'held', exp: Math.floor(Date.now() / 1000) + 600 })); return null; });
      st.signed = true;
      await now('lock', 20000);
      is(`${lang} · a page let in without a sign-in, and then refused: the lock, and the sign-in the tab has stored stays`, ['lock', true], [(await states()).at(-1), await ev(() => !!window.__stored())]);
      await open(lang, [], [0], { mode: 'ghostfleet', at: '/settings' });
      const byHand = await until(() => ev((x) => { const k = [...document.querySelectorAll('.settings-body button')].find(o => o.textContent.trim() === x); k?.click(); return !!k; }, words['phone.lockNow']), 15000);
      await now('lock', 6000);
      is(`${at}locked by hand: the lock, and nothing stored`, [true, 'lock', false], [byHand, (await states()).at(-1), await ev(() => !!window.__stored())]);
    }

    // IS THERE A FLEET BEHIND THIS PAGE AT ALL. Only an answer says no.
    if (wants('health')) {
      const [lang, words] = w < 500 ? ['es', es] : ['en', en], at = `${lang} · the first answer `;
      const asks = () => (st.reads[HEALTH] || []).length, health = (plan, who, o = {}) => open(o.lang || lang, [], who === 'held' ? [] : null, { health: plan, who, ...o });
      const seen = async (...bad) => (await states()).filter(s => bad.includes(s));
      const soon = (s) => ev((x) => { const k = window.__seen.find(y => y.s === x); return k && k.at - window.__asked < 3000 ? 'soon' : k ? `after ${k.at - window.__asked} ms` : 'never'; }, s);
      const said = ['about 5 s', words['phone.offlineNever'], words['phone.retry'], false, true, false];
      const saying = async () => { const c = await card(); return [await when(), c?.says, c?.button, c?.off, c?.inside, c?.sideways]; };

      // Somebody who is signed in.
      await health([5000], 'held');
      await now('ghosts', 20000);
      is(`${at}after 5 s, signed in: the app; no lock, no demo data, no face`, ['ghosts', [], [true, 0], 0], [(await states()).at(-1), await seen('lock', 'demo', 'wait'), await kept(), st.demo]);

      await health([12000, 'never', 'never'], 'held');
      await now('said', 15000);
      is(`${at}after 12 s, signed in: the page says so after a few seconds, with Try again`, said, await saying());
      await shot(`health-held-${w}-${lang}`);
      await now('ghosts', 16000);
      is(`${at}...and it counts when it comes: the app, no face asked for, and two asks out at most`, [all, [true, 0], 0, 2], [await drew(all), await kept(), st.demo, st.most]);
      // The phone writes down what the computer has switched off (web/src/adapter.js), for the next launch's menu.
      is(`${at}...and nothing is written down as switched off there for having been slow`, null, await ev(() => localStorage.getItem('gf.off')));

      await health(['never', 0], 'held');
      await now('ghosts', 20000);
      is(`${at}never, signed in: a second ask before the page says anything, and its answer opens the app`, [['empty', 'ghosts'], true, [true, 0]],
        [await calm(['empty', 'ghosts']), st.reads[HEALTH][1] - st.reads[HEALTH][0] < 5000, await kept()]);

      await health(['never', 'never', 0], 'held');
      await now('said', 15000);
      const before = asks();
      await press();
      await now('ghosts', 8000);
      is(`${at}never, twice: Try again asks at once, and that one opens the app`, [2, all, 3, [true, 0]], [before, await drew(all), asks(), await kept()]);

      await health(['never', 'never', 0], 'held');
      await now('ghosts', 40000);
      is(`${at}...and nobody presses it: asked again by itself until it is answered`, [all, 3, 2, [true, 0]], [await drew(all), asks(), st.most, await kept()]);

      await health([{ drop: 50 }, { drop: 50 }, 0], 'held');
      await now('ghosts', 20000);
      is(`${at}a connection that ends, twice, signed in: asked again, and the app`, [['empty', 'ghosts'], 3, [true, 0], 0], [await calm(['empty', 'ghosts']), asks(), await kept(), st.demo]);

      await health([{ html: 502 }, 0], 'held');
      await now('ghosts', 20000);
      is(`${at}a proxy's 502 is no answer from the computer: asked again, and the app`, [['empty', 'ghosts'], 2, [true, 0], 0], [await calm(['empty', 'ghosts']), asks(), await kept(), st.demo]);

      // Somebody who is not. The sensor's one attempt is kept for when there is a server to sign in to.
      const toLock = ['wait', 'said', 'lock'];
      await health([12000, 'never', 'never'], 'key');
      await now('said', 15000);
      const where = () => ev(() => [...document.querySelectorAll('.auth .link-btn')].map(x => x.textContent.trim()));
      is(`${at}after 12 s, signed out: the lock's card says so, with Try again and the way to another computer`, [said, [words['lock.where']], 0], [await saying(), await where(), (await kept())[1]]);
      await shot(`health-key-${w}-${lang}`);
      await now('lock', 16000);
      await until(() => ev(() => window.__faces > 0), 5000);
      is(`${at}...then the lock, and only then the face, once`, [toLock, 1, 0], [await drew(toLock), (await kept())[1], st.demo]);

      // What was out when the phone went to sleep, or lost its network, may never be answered: it is asked anew when the
      // page is looked at again and when the network is back. Being looked at does not spend the sensor's one attempt.
      for (const [what, who, wake, want, faces] of [['the page is looked at again', 'key', 'document.dispatchEvent(new Event("visibilitychange"))', toLock, 1],
        ['the network is back', 'held', 'dispatchEvent(new Event("online"))', all, 0]]) {
        await health(['never', 'never', 0], who);
        await now('said', 15000);
        const out = asks();
        await ev((x) => { new Function(x)(); return null; }, wake);
        await now(want.at(-1), 8000);
        if (faces) await until(() => ev(() => window.__faces > 0), 5000);
        is(`${at}never, twice, and ${what}: asked at once`, [2, want, 3, faces], [out, await drew(want), asks(), (await kept())[1]]);
      }

      const other = lang === 'es' ? ['en', en] : ['es', es];
      await health(['never', 'never'], 'key', { lang: other[0] });
      await now('said', 15000);
      is(`${other[0]} · the same card in the other language fits`, [said[0], other[1]['phone.offlineNever'], other[1]['phone.retry'], ...said.slice(3)], await saying());
      await shot(`health-key-${w}-${other[0]}`);

      await health([{ drop: 50 }, 0], 'key');
      await now('lock', 20000);
      is(`${at}a connection that ends, signed out: the lock, never the demo's door`, [['wait', 'lock'], 0], [await calm(['wait', 'lock']), st.demo]);

      // The computer itself, which asks nobody for a passkey. With the app pointed at it by its address, too: that it is the
      // server is known at once, and that this page is on it is not.
      const toApp = ['wait', 'said', 'ghosts'];
      for (const [what, base] of [['on the computer itself', ''], ['on the computer itself, chosen by its address', srv.base]]) {
        await health([12000, ...Array(9).fill('never')], 'desk', { base });       // the client before asked once per caller here
        await now('said', 15000); await now('ghosts', 16000);
        is(`${at}after 12 s, ${what}: the app by itself, and no passkey asked for`, [toApp, 0, 0], [await drew(toApp), (await kept())[1], st.demo]);
      }

      // AN ANSWER THAT SAYS NO: the page of a plain file server, which is where the demo is looked at.
      for (const [what, how] of [['a 404', 404], ['a page, 200', 200]]) for (const who of ['held', 'key']) {
        await health([{ html: how }], who);
        await now('demo', 15000);
        const want = [who === 'held' ? 'empty' : 'wait', 'demo'];
        is(`${at}${what}, ${who === 'held' ? 'signed in' : 'signed out'}: the demo, at once, and asked once`, [want, 'soon', 1], [await drew(want), await soon('demo'), asks()]);
      }

      // POINTED AT ANOTHER ADDRESS OF THE SAME COMPUTER, from Settings, and it is slow to answer: the lock comes down, says
      // so, and goes up by itself. Answered at once it is the same: this computer asks nobody for a passkey.
      const choose = async (where, choice) => {
        const there = await until(() => ev((box, label) => {
          const pick = [...document.querySelectorAll(`${box} .panel`)].find(x => x.querySelector('h2')?.textContent.includes(label))?.querySelector('[role=combobox]');
          if (!pick) return false;
          if (!document.querySelector('[role=option]')) { pick.click(); return false; }
          return true;
        }, where, words['settings.connection']), 15000);
        await ev((x) => { [...document.querySelectorAll('[role=option]')].find(k => k.textContent.trim() === x)?.click(); return null; }, choice);
        return !!there;
      };
      for (const [what, how, want] of [['at once', 0, ['wait', 'empty', 'fleet']], ['after 12 s', 12000, ['wait', 'said', 'fleet']]]) {
        await health([0, how, ...Array(9).fill(how && 'never')], 'desk', { mode: 'ghostfleet', at: '/settings' });
        const field = await choose('.settings-body', words['phone.conn.server']);
        await until(() => ev((x) => { const f = document.querySelector('.settings-body input[type=url]'); if (!f) return false; f.value = x; f.dispatchEvent(new Event('input', { bubbles: true })); return true; }, srv.base), 5000);
        await until(() => ev((x) => { const k = [...document.querySelectorAll('.settings-body .btn')].find(y => y.textContent.trim() === x); if (!k || k.disabled) return false; window.__seen.length = 0; k.click(); return true; }, words['settings.useServer']), 5000);
        await until(async () => (await states()).length >= want.length && (await states()).at(-1) === 'fleet', 25000);
        is(`${at}of a server chosen in Settings, ${what}: the app comes back by itself, and no passkey asked for`, [true, want, 0], [field, await (how ? drew : calm)(want), (await kept())[1]]);
      }

      // ...and the session of the place it left has ended: to the demo and back is a new sign-in, not the old one.
      await health([0], 'held', { mode: 'ghostfleet', at: '/settings' });
      await choose('.settings-body', words['phone.conn.fixtures']);
      await now('demo', 8000);
      await ev(() => { document.querySelector('.auth .link-btn')?.click(); return null; });
      await choose('.auth', words['phone.conn.auto']);
      await now('lock', 8000); await sleep(1000);
      is(`${at}of the demo chosen in Settings, and of this computer again: the lock, and the sign-in it had is gone`, ['lock', null], [(await states()).at(-1), await ev(() => window.__stored())]);

      // OFFLINE, WITH THE APP INSTALLED: the worker has the app, and nothing answers for the computer. Last: it needs the worker.
      await bypassWorker(b, false);
      await health([0], 'held');
      await until(() => ev(async () => !!(await navigator.serviceWorker.ready) && !!navigator.serviceWorker.controller), 20000);
      srv.close();
      for (const [who, want] of [['held', all], ['key', toLock]]) {
        await b.call('Page.navigate', { url: 'about:blank' });
        const up = health([], who);
        await until(() => ev(() => !!window.__asked), 15000);
        await now('said', 15000);
        const off = [await saying(), (await states()).slice(), (await kept())[1]];
        await srv.back();
        await up;
        await now(want.at(-1), 15000);
        is(`${at}cannot come, no network and the app installed, ${who === 'held' ? 'signed in' : 'signed out'}: it says so, and is there again when the computer is`, [said, want.slice(0, 2), 0, want], [...off, await drew(want)]);
        srv.close();
      }
      await srv.back();
    }
  } catch (e) {
    is('ran to the end', 'yes', String((e && e.stack) || e).split('\n')[0].slice(0, 200));
  } finally { try { await b.close(); } catch {} srv.close(); }
  return rows;
}

const got = await Promise.all([look(390, 844), look(1280, 800)]);
console.log(got.some(r => !r) ? `#SKIP${US}no chrome${US}` : got.flat().join('\n'));
process.exit(0);
