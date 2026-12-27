#!/usr/bin/env node
// test/helpers/mode-late-check.mjs — the two reads the app cannot open without, late: is the sign-in this page holds still
// good (web/src/phone.jsx), and which app does the person use (web/ui/mode.jsx). After a few seconds the page says the
// computer isn't answering, with Try again, and nothing but an answer opens the app or the lock. The real client in a real
// browser, at 390 and at 1280, in English and in Spanish, against a server that answers those reads when told to.
//
//     node test/helpers/mode-late-check.mjs                  # one "name <US> want <US> got" row per check
//     node test/helpers/mode-late-check.mjs --web <dir>      # another built client (how each row was seen red)
//     node test/helpers/mode-late-check.mjs --shots <dir>    # a picture of the card in each width and language
//     node test/helpers/mode-late-check.mjs --only signin    # one of: mode, signin
//
// THE PAGE WRITES DOWN EVERY STATE IT DRAWS, in order, from the moment the read goes out: `empty`, `said` (the sentence),
// `lock` (the sign-in), `ghosts` or `fleet` (which app is on the screen). The person here chose Ghosts, so `fleet` anywhere is the app opened
// on a guess, however short; and `said` on an ordinary start is a sentence that flashed. The client's times are its own,
// and are measured against a timer of the page's, started with the read: a machine that is late is late for both.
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
// ended with no answer, or a promise, answered when it is kept and with a 401 when it is kept with one. Past the plan's end
// a read is answered at once. `signed`: a server that wants a sign-in, and has `out` once it has said 401.
async function server() {
  const st = { plan: {}, reads: {}, hits: [], held: [], signed: false, out: false };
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
    const says = {
      [MODE]: { ok: true, mode: 'ghosts', ask: false },
      [SIGNIN]: { ok: true, jarvis_enabled: false, hosts: [], projects: [
        { name: 'acme-api', profile: 'work', path: '/Users/you/gf-demo/acme-api', agent: null, model: null, sched: null, sessions: { need: 0, working: 0, parked: 0, total: 1 } }] },
    }[p];
    if (says) {
      const reads = st.reads[p] ||= [], how = st.plan[p]?.[reads.length] ?? 0;
      reads.push(Date.now());
      if (how === 'never') return void st.held.push(req.socket);
      if (how.drop != null) return void setTimeout(() => req.socket.destroy(), how.drop);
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
const PAGE = (lang, first, held) => `(() => {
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
    const open = async (lang, plan, signin) => {
      const first = signin ? SIGNIN : MODE;
      if (script) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
      ({ identifier: script } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE(lang, first, !!signin) }));
      st.plan = { [MODE]: plan, [SIGNIN]: signin }; st.reads = {}; st.hits = []; st.signed = !!signin; st.out = false;
      await b.call('Page.navigate', { url: `${srv.base}/?n=${++n}` });
      await until(() => reads(first) > 0, 15000);
    };
    const when = async () => {
      await until(() => ev(() => !!window.__five), 15000);
      const [said, five, asked] = await ev(() => [window.__seen.find(k => k.s === 'said')?.at || 0, window.__five, window.__asked]);
      return said && Math.abs(said - five) < 1000 ? 'about 5 s' : said ? `${(said - asked) / 1000} s, where 5 s took ${(five - asked) / 1000}` : 'never';
    };

    if (ONLY !== 'signin') for (const [lang, words] of [['en', en], ['es', es]]) {
      const at = `${lang} · `;
      await open(lang, [1000]);
      await now('ghosts', 8000);
      is(`${at}answered after 1 s: the app, and no sentence before it`, ['empty', 'ghosts'], await drew(['empty', 'ghosts']));

      let answer;
      await open(lang, [new Promise(ok => { answer = ok; })]);
      await now('said', 15000);
      const c = await card();
      is(`${at}no answer yet: the page says so after a few seconds, with Try again`, ['about 5 s', words['phone.offlineNever'], words['phone.retry'], false], [await when(), c?.says, c?.button, c?.off]);
      is(`${at}...the sentence and its button inside the card, nothing sideways${w < 500 ? ', the button a finger tall' : ''}`, [true, false, true], [c?.inside, c?.sideways, w < 500 ? c?.tall >= 44 : c?.tall > 0]);
      await shot(`late-${w}-${lang}`);
      await at8(MODE, answer);
      await now('ghosts', 9000);
      is(`${at}...and answered after 8 s, the app opens by itself, the one the person chose`, [all, 1], [await drew(all), reads()]);

      // The second try ends with no answer, the third is never answered, the fourth is.
      await open(lang, ['never', { drop: 50 }, 'never', 0]);
      await now('said', 15000);
      await sleep(3000);
      is(`${at}never answered: the sentence stays`, ['said', 1, false], [(await states()).at(-1), reads(), (await card())?.off]);
      await press();
      await until(() => reads() === 2, 4000);
      await until(async () => (await card())?.off === false, 9000);
      is(`${at}...Try again asks anew with the first still out; no answer to it opens nothing, and it can be pressed again`, [2, 'said', false], [reads(), (await states()).at(-1), (await card())?.off]);
      await press();
      await until(() => reads() === 3, 4000);
      const busy = (await card())?.off, back = await until(async () => (await card())?.off === false, 9000);
      is(`${at}...a try that is never answered either: its button is off, and comes back`, [3, true, true, 'said'], [reads(), busy, back, (await states()).at(-1)]);
      await press();
      await now('ghosts', 6000);
      is(`${at}...one that is answered opens the app, and the fleet was never on the screen`, [all, 4], [await drew(all), reads()]);

      if (lang !== 'en') continue;
      // The browser gives up on a request in the end, or the computer goes to sleep under it.
      await open(lang, [{ drop: 7000 }]);
      await now('ghosts', 16000);
      is(`${at}a read that ends with no answer once that is said opens nothing: it is asked again by itself, and that answer opens the app`, [all, 2], [await drew(all), reads()]);
    }

    // THE SIGN-IN THIS PAGE HOLDS, asked about first of all. Silence changes what is shown and nothing else.
    if (ONLY !== 'mode') {
      const [lang, words] = w < 500 ? ['es', es] : ['en', en], at = `${lang} · a held sign-in, `;
      const kept = () => ev(() => [window.__stored() === window.__was, window.__faces]);
      const promise = () => { let keep; return [new Promise(ok => { keep = ok; }), keep]; };

      await open(lang, [], [1000]);
      await now('ghosts', 8000);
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
