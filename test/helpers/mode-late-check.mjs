#!/usr/bin/env node
// test/helpers/mode-late-check.mjs — the first two reads of a launch, late: is the sign-in this page holds still good
// (web/src/phone.jsx), and which app does the person use (web/ui/mode.jsx). Without the first there is nothing to show:
// after a few seconds the page says the computer isn't answering, with Try again, and nothing but an answer opens the app
// or the lock. Without the second the app opens all the same, as this browser showed it last and else in Ghosts, and the
// server is asked until it says. The real client in a real browser, at 390 and at 1280, in English and in Spanish, against
// a server that answers those reads when told to.
//
//     node test/helpers/mode-late-check.mjs                  # one "name <US> want <US> got" row per check
//     node test/helpers/mode-late-check.mjs --web <dir>      # another built client (how each row was seen red)
//     node test/helpers/mode-late-check.mjs --shots <dir>    # a picture of the card in each width and language
//     node test/helpers/mode-late-check.mjs --only signin    # one of: mode, signin
//
// THE PAGE WRITES DOWN EVERY STATE IT DRAWS, in order, from the moment the read goes out: `empty`, `said` (the sentence),
// `lock` (the sign-in), `ghosts` or `fleet` (which app is on the screen). So a `fleet` nobody's answer and nobody's last
// visit stands behind is seen however short it was, and `said` on an ordinary start is a sentence that flashed. The
// client's times are its own, and are measured against a timer of the page's, started with the read: a machine that is
// late is late for both.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentSecurityPolicy } from '../../lib/csp.mjs';
import { launch, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const WEB = path.resolve(opt('--web') || path.join(ROOT, 'web'));
const SHOTS = opt('--shots');
const ONLY = opt('--only');
const MODE = '/api/ui-mode', SIGNIN = '/api/projects';
const US = '\x1f';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// `plan` is what the first read of a path, the second and so on get: a number of ms, 'never', { drop: ms }, the connection
// ended with no answer, { code }, that refusal, or a promise, answered when it is kept and with a 401 when it is kept with
// one. Past the plan's end a read is answered at once. `mode` is what the person's choice is, and `made` counts the ghosts
// asked for. `signed`: a server that wants a sign-in, and has `out` once it has said 401.
async function server() {
  const st = { plan: {}, reads: {}, hits: [], held: [], mode: 'ghosts', page: 0, made: 0, signed: false, out: false };
  const json = (res, code, j) => { if (res.destroyed) return; res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify(j)); };
  const s = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (!p.startsWith('/api/')) {
      const f = path.join(WEB, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!path.resolve(f).startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', connection: 'close', 'content-security-policy': contentSecurityPolicy() }); res.end(buf);
      });
    }
    if (p === '/api/health') return json(res, 200, { ok: true, version: 'mode-late-check', local_trust: !st.signed });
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
    if (p === '/api/ghosts') return json(res, 200, { ok: true, project: 'ghosts', ghosts: [] });
    json(res, 404, { ok: false, text: '' });
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { st, base: `http://localhost:${s.address().port}`, close: () => { for (const k of st.held) k.destroy(); s.close(); s.closeAllConnections?.(); } };
}

// `held`: the page opens with a sign-in and a passkey of its own, as after a reload. Every face asked for is counted, and
// none is given.
// `fresh`: a browser that has never been here.
const PAGE = (lang, first, held, fresh) => `(() => {
  if (${fresh}) localStorage.clear();
  localStorage.setItem('gfw.lang', ${JSON.stringify(lang)});
  sessionStorage.clear(); localStorage.removeItem('gf.cred:' + location.origin);
  if (${held}) {
    sessionStorage.setItem('gf.session:' + location.origin, JSON.stringify({ t: 'held', exp: Math.floor(Date.now() / 1000) + 600 }));
    localStorage.setItem('gf.cred:' + location.origin, 'AAAA');
  }
  window.__stored = () => sessionStorage.getItem('gf.session:' + location.origin);
  window.__was = window.__stored(); window.__faces = 0;
  if (navigator.credentials) navigator.credentials.get = () => { window.__faces++; return new Promise(() => {}); };
  const seen = window.__seen = [], real = window.fetch;
  window.fetch = (u, ...a) => {
    if (!window.__asked && String(u?.url || u).includes('${first}')) { window.__asked = Date.now(); setTimeout(() => { window.__five = Date.now(); }, 5000); look(); }
    return real(u, ...a);
  };
  const look = () => {
    if (!window.__asked) return;
    const app = document.querySelector('.app .main');
    const s = app ? (document.querySelector('.topbar .brand b')?.textContent === 'Ghosts' ? 'ghosts' : 'fleet') : document.querySelector('.auth .unread .err') ? 'said' : document.querySelector('.auth .gate-notes') ? 'lock' : 'empty';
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
    // Both: the bypass does nothing without the network domain on, and the client's worker would answer for its files.
    await b.call('Network.enable');
    await b.call('Network.setBypassServiceWorker', { bypass: true });
    const ev = (fn, ...a) => b.evaluate(fn, ...a);
    const until = async (cond, ms) => { const t0 = Date.now(); let v = await cond(); while (!v && Date.now() - t0 < ms) { await sleep(60); v = await cond(); } return v; };
    const states = () => ev(() => window.__seen.map(x => x.s));
    // As drawn; when that is not what was wanted, with the second each came at.
    const drew = async (want) => { const got = await states(); return JSON.stringify(got) === JSON.stringify(want) ? got : ev(() => window.__seen.map(x => `${x.s} at ${((x.at - window.__asked) / 1000).toFixed(1)} s`)); };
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
    const open = async (lang, plan, signin, { mode = 'ghosts', fresh = true, at = '/' } = {}) => {
      const first = signin ? SIGNIN : MODE;
      if (script) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
      ({ identifier: script } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE(lang, first, !!signin, fresh) }));
      st.plan = { [MODE]: plan, [SIGNIN]: signin }; st.reads = {}; st.hits = []; st.mode = mode; st.page = ++n; st.made = 0; st.signed = !!signin; st.out = false;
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
    if (ONLY !== 'signin') for (const lang of ['en', 'es']) {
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
    if (ONLY !== 'mode') {
      const [lang, words] = w < 500 ? ['es', es] : ['en', en], at = `${lang} · a held sign-in, `;
      const kept = () => ev(() => [window.__stored() === window.__was, window.__faces]);
      const promise = () => { let keep; return [new Promise(ok => { keep = ok; }), keep]; };

      await open(lang, [], [1000]);
      await now('ghosts', 20000);   // what was drawn is asked, not how soon: a busy runner had drawn nothing at all after 8 s
      is(`${at}answered after 1 s: the app, and no sentence before it`, ['empty', 'ghosts'], await drew(['empty', 'ghosts']));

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
    }
  } catch (e) {
    is('ran to the end', 'yes', String((e && e.stack) || e).split('\n')[0].slice(0, 200));
  } finally { try { await b.close(); } catch {} srv.close(); }
  return rows;
}

const got = await Promise.all([look(390, 844), look(1280, 800)]);
console.log(got.some(r => !r) ? `#SKIP${US}no chrome${US}` : got.flat().join('\n'));
process.exit(0);
