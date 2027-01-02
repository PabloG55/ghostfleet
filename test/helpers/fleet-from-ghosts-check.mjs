#!/usr/bin/env node
// test/helpers/fleet-from-ghosts-check.mjs — what of the fleet reaches somebody who is in Ghosts, and has projects: a
// session's request for their OK, an address into the fleet, and how many wait. The client on its fixtures, in a real
// browser, at 390 and at 1280, in English and in Spanish. The four share nothing, so each is a process of its own with
// a browser of its own, all four at once, and they are told in one order.
//
//     node test/helpers/fleet-from-ghosts-check.mjs                  # one "name <US> want <US> got" row per check
//     node test/helpers/fleet-from-ghosts-check.mjs --source <dir>   # another checkout's client (how each row was seen red)
//     node test/helpers/fleet-from-ghosts-check.mjs --shots <dir>    # a picture of each
//     node test/helpers/fleet-from-ghosts-check.mjs --only 390-es    # one width in one language
//
// The requests' cards were drawn on Home and nowhere else, and every address but a ghost's went to the ghosts without a
// word: the phone rang, the person tapped, and what it rang for was not there. That was somebody who had picked Ghosts;
// since Ghosts is what opens for whoever has not chosen, it is everybody new who has projects.
//   Nothing here is chosen for the person: the demo keeps a choice in this browser (gf.fixture.uimode), so it is read there.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, serveDir, sleep, bypassWorker } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
const SOURCE = path.resolve(opt('--source') || ROOT), SHOTS = opt('--shots'), ONLY = opt('--only'), US = '\x1f', rows = [];
const is = (n, want, got) => rows.push(n + US + JSON.stringify(want ?? null) + US + JSON.stringify(got ?? null));
if (!ONLY) {
  const COMBOS = ['390-en', '390-es', '1280-en', '1280-es'];
  const ran = await Promise.all(COMBOS.map((c) => new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--only', c], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; p.stdout.setEncoding('utf8').on('data', (d) => { out += d; }); p.on('close', (code, sig) => done({ c, out: out.split('\n').filter(Boolean), code: sig || code }));
  })));
  if (ran.some(r => r.out[0] === '#SKIP')) { process.stdout.write('#SKIP\n'); process.exit(0); }
  // What is said once of a whole run, by this check and by the browser's library, is one row for the four and says
  // whose it is; one that did not end well has nothing of its own to say.
  const ONCE = ['the run had no Content-Security-Policy violation', 'no page error'], once = (l) => ONCE.includes(l.split(US)[0]);
  const all = (name) => { const had = ran.map(r => [r.c, r.out.find(l => l.startsWith(name + US))?.split(US)]);
    const told = (k, none) => JSON.stringify(Object.fromEntries(had.map(([c, v]) => [c, v ? v[k] : none])));
    return [name, told(1, 'a row'), told(2, 'no row: it did not run to its end')].join(US); };
  process.stdout.write([...ran.flatMap(r => r.out.filter(l => !once(l))), ...ONCE.map(all)].join('\n') + '\n', () => process.exit(ran.some(r => r.code !== 0) ? 1 : 0));
  await new Promise(() => {});
}
const fixture = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'web/fixtures', f), 'utf8'));

// One of the demo's projects is made the ghosts' own, and one of its sessions asks too: a ghost's request is in the list
// with the others, and is not one of the projects'.
const PROJECTS = fixture('projects.json'), ASKS = fixture('asks.json');
const withGhosts = { ...PROJECTS, projects: PROJECTS.projects.map(p => (p.name === 'scratch' ? { ...p, ghosts: true } : p)) };
const onlyGhosts = { ...PROJECTS, projects: withGhosts.projects.filter(p => p.ghosts) };
const oneMore = { ...ASKS, asks: [...ASKS.asks, { ...ASKS.asks[0], project: 'scratch', session: 'steady-heron', prompt: { ...ASKS.asks[0].prompt, fingerprint: 'a-ghosts-own' } }] };

let srv, b;
try {
  srv = await serveDir(path.join(SOURCE, 'web'));
  try { b = await launch({ width: 1280, height: 800, scale: 1, mobile: false }); }
  catch (e) { if (!/no chrome/i.test(String(e && e.message))) throw e; process.stdout.write('#SKIP\n'); srv.close(); process.exit(0); }
  const errors = [];
  // What the demo's server says this time, by file; `held` is a read that is not answered until it is let go.
  let says = {}, held = [];
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]);
    if (m !== 'Fetch.requestPaused') return;
    const v = says[p.request.url.replace(/^.*\/fixtures\/|\?.*$/g, '')];
    if (v === 'held') held.push(p.requestId);
    else if (v) b.call('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(v)).toString('base64') }).catch(() => {});
    else b.call('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
  });
  await bypassWorker(b);
  await b.call('Fetch.enable', { patterns: ['asks', 'projects', 'ui-mode'].map(f => ({ urlPattern: `*/fixtures/${f}.json*` })) });
  // The news of an address, held back for as long as a row says. Before the client's own listener: they hear it in turn.
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('hashchange', (e) => { const ms = window.holdNews; if (!ms) return;
    window.holdNews = 0; e.stopImmediatePropagation(); setTimeout(() => dispatchEvent(new HashChangeEvent('hashchange')), ms); });` });
  const letGo = async () => { const h = held; held = []; says = { ...says, 'ui-mode.json': null }; for (const requestId of h) await b.call('Fetch.continueRequest', { requestId }).catch(() => {}); };
  // The one read that was held is answered, with what the server says now.
  const answer = async (file, v) => { const h = held; held = []; says = { ...says, [file]: v };
    for (const requestId of h) await b.call('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(v)).toString('base64') }).catch(() => {}); };
  const ev = (fn, ...a) => b.evaluate(fn, ...a);
  const until = async (fn, ms = 8000, ...a) => { const end = Date.now() + ms; for (;;) { const v = await ev(fn, ...a).catch(() => null); if (v || Date.now() > end) return v; await sleep(60); } };

  for (const [w, h] of [[390, 844], [1280, 800]]) for (const [lang, W] of [['en', en], ['es', es]]) {
    const at = `${w} ${lang} · `, pic = `${w}-${lang}`, phone = w < 900;
    if (ONLY && ONLY !== pic) continue;
    await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: phone });
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await sleep(500); const r = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${pic}-${n}.png`), Buffer.from(r.data, 'base64')); };
    // Past the demo's lock, and there: the app drawn, whichever it is.
    const enter = () => until((r) => { [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.trim() === r)?.click(); return !!document.querySelector('.app .main'); }, 15000, W['lock.bypass']);
    // Opened at `hash` by a person with projects, or as `say` has it, who has chosen nothing.
    const open = async (hash, say = {}) => {
      says = {}; await letGo();
      await b.call('Page.navigate', { url: `${srv.base}/fixtures/ui-mode.json` }); await sleep(120);
      await ev((l) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gf.base', 'fixtures'); localStorage.setItem('gfw.lang', l); localStorage.setItem('gf.claudeSignin.offered', '1'); return null; }, lang);
      says = { 'projects.json': withGhosts, 'asks.json': oneMore, ...say };
      await b.call('Page.navigate', { url: `${srv.base}/?${Math.random()}${hash}` });
      await enter();
    };
    const app = () => ev(() => (document.querySelector('.app.ghosts-only') ? 'ghosts' : 'fleet'));
    const chosen = () => ev(() => localStorage.getItem('gf.fixture.uimode'));
    const here = () => ev(() => location.hash);
    // The dialog that is up: its name, how it stands, and how many requests are in it.
    const dialog = () => ev(() => {
      const m = [...document.querySelectorAll('.scrim .modal')].at(-1);
      if (!m) return null;
      const r = m.getBoundingClientRect(), low = Math.abs(innerHeight - r.bottom) < 2;
      return { name: m.getAttribute('aria-label'), requests: m.querySelectorAll('.asks-item').length,
        stands: low && r.width >= innerWidth - 2 ? 'a sheet' : !low && Math.abs(r.left - (innerWidth - r.right)) < 2 ? 'centred' : `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` };
    });
    const up = async (ms = 8000) => { await until(() => !!document.querySelector('.scrim .modal'), ms); await sleep(450); return dialog(); };
    const none = () => until(() => !document.querySelector('.scrim .modal'), 5000);
    // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
    const press = async (sel, name = '') => { const f = (s, n) => [...document.querySelectorAll(`.scrim .modal ${s}`)].find(x => !n || x.textContent.trim() === n || x.getAttribute('aria-label') === n);
      const src = `(${f})`; await until(new Function('s', 'n', `const e = ${src}(s, n); return !!e && e.getAttribute('aria-disabled') !== 'true' && !e.disabled;`), 4000, sel, name);
      return ev(new Function('s', 'n', `const e = ${src}(s, n); e?.click(); return !!e;`), sel, name); };
    const stands = phone ? 'a sheet' : 'centred';
    const menu = async () => { if (phone) { await ev(() => { document.querySelector('.menu-btn, .ghost-menu')?.click(); return null; }); await sleep(450); } };
    // The number on the row that leads to the projects; '' is the row with none, null is no row.
    const cut = () => ev((p) => { const x = document.querySelector(p ? '.side .to-fleet .ellipsis' : '.ghost-roster .to-fleet .ellipsis'); return x ? x.scrollWidth > x.clientWidth : null; }, phone);
    const onRow = () => ev((p) => { const x = document.querySelector(p ? '.side .to-fleet' : '.ghost-roster .to-fleet'); return x ? x.querySelector('.badge')?.textContent ?? '' : null; }, phone);

    // ── a session waits for an OK, and the phone rang ──
    await open('#asks');
    const d = await up();
    is(`${at}a push about a request opens it over the ghosts`, ['ghosts', stands, 3], [await app(), d?.stands, d?.requests]);
    is(`${at}...and the line it has at the foot of Home is not here`, 0, await ev(() => document.querySelectorAll('.asks-fold').length));
    await shot('request');
    for (let i = 0; i < 3; i++) { await press('.asks-item .ask.permission .opt'); await until((n) => document.querySelectorAll('.asks-item').length <= n, 4000, 2 - i); }
    await none();
    is(`${at}...answered there: the dialog is gone, it is still Ghosts, and nothing was chosen`, ['ghosts', null, null], [await app(), await dialog(), await chosen()]);

    await open('#/ghosts/steady-heron');
    await until(() => !!document.querySelector('.ghost-chat, .ghost-head'));
    await ev(() => { navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: 'asks' } })); return null; });
    const over = await up();
    await press('.x');
    await none();
    is(`${at}...in the middle of a ghost's chat: over it, and closed, the chat is there`, [3, null, '#/ghosts/steady-heron'], [over?.requests, await dialog(), await here()]);

    // Tapped in the very moment what draws the requests is put on the page, before the browser has painted it: from inside
    // the change itself, which no wait of this check's could hit. On a slow machine that moment is long.
    await open('#/ghosts/steady-heron', { 'projects.json': 'held' }); await until(() => !!document.querySelector('.app.ghosts-only')); await until(() => !!document.querySelector('.ghost-chat, .ghost-head'));
    for (let i = 0; !held.length && i < 100; i++) await sleep(60);
    await ev(() => { window.tapped = 0; const o = new MutationObserver(() => { if (!document.querySelector('.to-fleet')) return;
      o.disconnect(); window.tapped++; navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: 'asks' } })); });
      o.observe(document.body, { childList: true, subtree: true }); return null; });
    await answer('projects.json', withGhosts);
    is(`${at}...and in the moment they can first be shown`, [3, 1, '#/ghosts/steady-heron'], [(await up())?.requests, await ev(() => window.tapped), await here()]);

    // Tapped while the app is still opening, with one of its reads unanswered: which app this is, or what projects there are.
    const early = async (file, say) => { await open('#/ghosts/steady-heron', { [file]: 'held' }); await until(() => !!document.querySelector('.ghost-chat, .ghost-head'));
      await until(() => !!document.querySelector('.app.ghosts-only')); const n = held.length;
      await ev(() => { navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: 'asks' } })); return null; }); await sleep(400);
      const before = [n > 0, await here(), await dialog()]; await answer(file, say);
      return [...before, (await up())?.requests, await here()]; };
    const stay = [true, '#/ghosts/steady-heron', null, 3, '#/ghosts/steady-heron'], whole = { ok: true, mode: 'ghostfleet', chosen: true };
    is(`${at}...before the projects have been read, and before the server has said which app it is: the chat stays, and the request opens over it when they are; when it is the whole app after all, over its Home`,
      { projects: stay, 'which app': stay, 'the whole app': [...stay.slice(0, 4), '#/'] },
      { projects: await early('projects.json', withGhosts), 'which app': await early('ui-mode.json', { ...whole, mode: 'ghosts' }), 'the whole app': await early('ui-mode.json', whole) });

    // ── how many wait ──
    await open('#/ghosts/steady-heron'); await menu();
    await until((p) => !!document.querySelector(p ? '.side .to-fleet .badge' : '.ghost-roster .to-fleet .badge'), 5000, phone);
    is(`${at}the row to the projects says how many of their sessions wait, a ghost's own not among them, and its words are whole`, ['2', false], [await onRow(), await cut()]);
    await shot('row');
    await open('#/', { 'asks.json': { ...ASKS, asks: [] } });
    await menu(); await until((p) => !!document.querySelector(p ? '.side .to-fleet' : '.ghost-roster .to-fleet'), 5000, phone); await sleep(300);
    is(`${at}...and no number when none does`, '', await onRow());

    const T = W['mode.elsewhere.title'] || 'no such words', GO = W['mode.elsewhere.go'] || 'no such words', STAY = W['mode.elsewhere.stay'] || 'no such words';
    // The phone's menu lies over every dialog, so what a tapped notification opened was under it.
    if (phone) {
      const tapped = async (what) => { await menu(); const was = await ev(() => !!document.querySelector('.side.open'));
        await ev((o) => { navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: o } })); return null; }, what); await sleep(1200);
        return [was, ...await ev(() => { const m = document.querySelector('.scrim .modal'), r = m?.getBoundingClientRect(); return [!!document.querySelector('.side.open'), !!m && m.contains(document.elementFromPoint(r.left + 40, r.top + 20))]; })]; };
      await open('#/ghosts/steady-heron'); await until(() => !!document.querySelector('.ghost-menu')); const asked = await tapped('asks'); await shot('menu-was-open');
      await open('#/ghosts/steady-heron'); await until(() => !!document.querySelector('.ghost-menu'));
      is(`${at}a notification tapped with the menu open: the menu goes, and what it opened is on top`, [[true, false, true], [true, false, true]], [asked, await tapped('waiting')]);
      await open('#/', { 'ui-mode.json': { ok: true, mode: 'ghostfleet', chosen: true } }); await until(() => !!document.querySelector('.menu-btn'));
      const whole = await tapped('waiting');
      is(`${at}...and in the whole app the page it opened is not left under the menu`, [true, false, '#/queue'], [whole[0], whole[1], await here()]);
    }

    // Slow, and with no words of their own: once at each width.
    if (lang === 'en') {
      const one = (fp, session) => ({ ...ASKS, asks: [{ ...ASKS.asks[0], session, prompt: { ...ASKS.asks[0].prompt, fingerprint: fp } }] }), nobody = { ...ASKS, asks: [] };
      await open('#asks', { 'asks.json': nobody }); await sleep(2500);
      const before = await dialog(); says = { ...says, 'asks.json': one('late', 'api-fix') };
      is(`${at}...a request that reaches the list after the tap: nothing is said, then it opens`, [null, 1], [before, (await up(9000))?.requests]);
      await press('.asks-item .ask.permission .opt'); await none();
      says = { ...says, 'asks.json': one('another', 'docs-pass') }; await sleep(5500);
      const later = await dialog(); await menu();
      is(`${at}...answered, the next request of another session does not open by itself: it is the number`, [null, '1'], [later, await onRow()]);
      await open('#asks', { 'asks.json': nobody }); await sleep(17000);
      const gone = [await app(), await dialog(), await here()];
      says = { ...says, 'asks.json': one('another', 'docs-pass') }; await sleep(5500);
      is(`${at}...a push for a request that is already gone leaves nothing, then or later`, [['ghosts', null, '#/ghosts'], null, null], [gone, await dialog(), await chosen()]);
      // The app hears of an address a moment after the browser has it. A redraw in between is one with the new address and the
      // old page: the news is held here until the list of requests has changed, which redraws the app.
      await open('#/ghosts/steady-heron'); await sleep(1500); says = { ...says, 'asks.json': one('another', 'docs-pass') };
      await ev(() => { window.holdNews = 5500; location.hash = '#/queue'; return null; });
      const told = await up(12000), stood = await here(); await press('button', GO); await until(() => !document.querySelector('.app.ghosts-only'), 5000); await sleep(300);
      is(`${at}...the app redrawn between an address and the news of it: the page they are on is still that one`, [T, '#/ghosts/steady-heron', '#/queue'], [told?.name, stood, await here()]);
    }

    // ── an address into the fleet ──
    await open('#/p/acme-api/s/api-fix');
    const l = await up(3000);
    is(`${at}a link to a session: Ghosts, and a dialog that says it is in their projects`, ['ghosts', T, stands], [await app(), l?.name, l?.stands]);
    await shot('elsewhere');
    const stayed = await press('button', STAY);
    await none();
    is(`${at}...staying: Ghosts, and nothing chosen`, [true, 'ghosts', null, null], [stayed, await app(), await dialog(), await chosen()]);
    await b.call('Page.reload'); await enter(); await sleep(1200);
    is(`${at}...and it does not come back by itself, loaded again`, ['ghosts', null], [await app(), await dialog()]);
    await ev(() => { location.hash = '#/p/acme-api/s/api-fix'; return null; });
    const again = await up(3000), went = await press('button', GO);
    await until(() => !document.querySelector('.app.ghosts-only'), 5000); await sleep(300);
    is(`${at}...the link pressed again asks again, and its button opens that session in the whole app, kept as the choice`, [T, true, 'fleet', '#/p/acme-api/s/api-fix', 'ghostfleet'], [again?.name, went, await app(), await here(), await chosen()]);
    await shot('went');

    await open('#asks'); await up();
    await press('.asks-who a'); await until((n) => document.querySelector('.scrim .modal')?.getAttribute('aria-label') === n, 5000, T);
    is(`${at}a request's name, pressed in Ghosts: the same dialog, about its session`, [T, 'ghosts'], [(await dialog())?.name, await app()]);
    await open('#asks'); await up();
    await press('.asks-item:last-child .asks-who a'); await until(() => location.hash === '#/ghosts/steady-heron', 5000); await sleep(300);
    is(`${at}...and a ghost's own is its chat, with no dialog`, ['#/ghosts/steady-heron', null], [await here(), await dialog()]);

    const pushed = {};
    for (const [push, what] of [['#waiting', 'the queue'], ['#jarvis', 'the first page']]) {
      await open(push);
      const p = await up(3000); await press('button', GO);
      await until(() => !document.querySelector('.app.ghosts-only'), 5000); await sleep(300);
      pushed[what] = [p?.name, await app(), await here()];
    }
    is(`${at}a push that opens the queue, and one that opens the first page: the same, and there`, { 'the queue': [T, 'fleet', '#/queue'], 'the first page': [T, 'fleet', '#/'] }, pushed);

    // The page they are on is not left for it, a chat in the middle of being read least of all.
    await open('#/ghosts/steady-heron'); await until(() => !!document.querySelector('.ghost-chat, .ghost-head'));
    await ev(() => { document.querySelector('.ghosts').dataset.seen = 'yes'; navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: 'waiting' } })); return null; });
    const onChat = await up(3000), under = await here();
    await shot('over-a-chat');
    await press('button', STAY); await none();
    is(`${at}...in the middle of a ghost's chat: over it, and staying is staying there`, [T, '#/ghosts/steady-heron', '#/ghosts/steady-heron', 'yes'], [onChat?.name, under, await here(), await ev(() => document.querySelector('.ghosts')?.dataset.seen)]);
    await ev(() => { location.hash = '#/p/scratch/s/quiet-tern'; return null; }); await until(() => location.hash === '#/ghosts/quiet-tern', 4000); await sleep(300);
    is(`${at}...and an address of another ghost's session goes to that ghost`, ['#/ghosts/quiet-tern', null], [await here(), await dialog()]);

    // ── a guess, and somebody with nothing over there ──
    await open('#/p/acme-api', { 'ui-mode.json': 'held' });
    await until(() => !!document.querySelector('.app.ghosts-only'), 9000); await sleep(1200);
    const guess = [await app(), await dialog(), await here()];
    await letGo();
    is(`${at}before the server has said which app it is: Ghosts, no dialog and the address kept; then the dialog`, [['ghosts', null, '#/p/acme-api'], T], [guess, (await up(9000))?.name]);

    await open('#/p/acme-api', { 'projects.json': onlyGhosts }); await sleep(1500);
    const link = [await app(), await dialog()];
    await open('#asks', { 'projects.json': onlyGhosts }); await sleep(1500);
    const rang = [await app(), await dialog()];
    await menu();
    is(`${at}whoever has only ghosts sees none of it: no dialog for either, and no row`, [['ghosts', null], ['ghosts', null], null], [link, rang, await onRow()]);
  }
  is('no page error', [], errors);
} finally {
  if (b) await b.close().catch(() => {});
  srv?.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
process.exit(0);
