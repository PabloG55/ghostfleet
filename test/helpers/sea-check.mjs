#!/usr/bin/env node
// sea-check — the first page is a sea (web/ui/sea.jsx): every project a fleet, every session a
// boat, a camera that is the only thing that moves. Drawn by a real browser on the fixture fleet,
// at a phone's size and at a desk's, and asked what a person and a screen reader would ask of it.
//
//     node test/helpers/sea-check.mjs [--web <dir>]   # "name <US> want <US> got" rows
//
// --web serves another copy of the client (a built one broken on purpose, to watch a row go red)
// in place of the repo's web/.
//
// WHAT EACH PART IS FOR:
//   - every project a fleet, every session a boat: the sea replaced a list, and a list shows
//     everything; a sea that drew 9 of 10 boats would look exactly as calm as one that drew 10.
//     The boats are asked of the page's own data layer (api.js, the module instance the app runs),
//     so a fixture that grows is counted too.
//   - a boat is a named link from anywhere: from far the boats are too small to aim at, and the
//     first version that took them out of the tab order took them out of the reader's reach too.
//   - places that never move: a fleet's place is its name's (sea-layout.js); the rows reload, add
//     a project, open a fleet, light a state and search, and ask after each that no fleet moved.
//   - the camera: a tap, ⏎, Esc and the back button, each asked of the page's history and of the
//     bar that names the fleet, so a camera that flew without the entry (or the other way) fails.
//   - the search: a project, a session, a name with an accent typed without it, and several.
//   - the states' counts: a count that is its boats, a tap that lights them and dims the rest
//     without moving anything, a second tap that clears it.
//   - the list's actions, each where it lives now (the PR's inventory).
//   - motion: running idle, none under reduced motion or with the page hidden. Both directions,
//     because a sea with no animation at all would pass the second half.
//
//   - the camera's hand: a wheel zooms around the pointer and never scrolls the page, a drag
//     pans, a pinch (a trackpad's, two fingers') zooms, + - 0 from the keys, and the limits.
//   - a fleet is its name: a row without one is not drawn, and a flag the declutter crowds out
//     is not drawn either, rather than drawn as a light and a count.
//   - a dense fleet: 37 sessions with long names, close up, zoomed in and out, and no boat, name
//     or z of one touches another's; and no fleet lies across another.
//
// The variants reach the page through its own fetch: a script installed before the app runs
// rewrites the fixture reads for ?sea=more (a project added), ?sea=accent (a project and a
// session named with accents), ?sea=need (two sessions that need the owner), ?sea=blank (rows
// with no name: empty, blank, and a paired machine's address with nothing before the @),
// ?sea=lots (27 projects, too many flags for a phone's whole sea) and ?sea=dense (acme-api with
// 36 sessions and its lead, many of them long names).
//   ONE BROWSER AT A TIME, phone then desk: the suite's ceiling is four.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const wi = process.argv.indexOf('--web');
const WEB = wi > 0 && process.argv[wi + 1] ? path.resolve(process.argv[wi + 1]) : path.join(ROOT, 'web');
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const skipGroup = (what, why) => rows.push('#SKIP' + US + what + US + why);
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

const LONG = ['connect-picker-search-a11y', 'billing-svc-invoice-retry-backoff', 'web-polish', 'tide-chart', 'accounts-sync',
  'connect-retry', 'docs-pass', 'types', 'list-pages', 'cache-keys', 'rate-limit', 'csv-export', 'toolbox-release-notes-2026',
  'scratch-playground', 'acme-web-checkout-flow-redesign', 'api-fix', 'phone-fit', 'pair-tools', 'ledger-replay', 'push-hold',
  'serve-idle', 'meter-corpus', 'grid-parity', 'handoff-shift', 'know-bench', 'lists-check', 'md-check', 'name-sweep',
  'observe-check', 'pane-render', 'peek-check', 'press', 'secrets', 'send-scroll', 'browser-stall', 'local-trust'];
const LOTS = ['acme-docs', 'acme-mobile', 'billing-ui', 'toolbox-cli', 'scratch-2', 'acme-infra', 'acme-data', 'ops-runbooks', 'acme-site',
  'acme-api@vm', 'acme-web@vm', 'toolbox@vm', 'billing-svc@vm', 'scratch@vm', 'acme-ml', 'acme-auth', 'acme-ios', 'acme-android',
  'billing-jobs', 'toolbox-ci', 'ops-alerts', 'acme-cdn'];
// Fleets with no boat and a long name on a paired machine: from far each is a flag much wider
// than its fleet, the case where a fit that settles the flags' width in a few rounds stopped
// short and left the outermost flag half off the screen.
const EDGE = ['billing-svc-reconciliation@build-mac', 'acme-web-checkout-flow@laptop', 'toolbox-release-notes@vm'];
const INJECT = `(() => {
  const v = new URLSearchParams(location.search).get('sea') || '';
  const LONG = ${JSON.stringify(LONG)}, LOTS = ${JSON.stringify(LOTS)}, EDGE = ${JSON.stringify(EDGE)};
  // The fixture where acme-api's sessions are asleep, and one's wake fails (api.js fleet_wake).
  if (v === 'asleep') { try { localStorage.setItem('gf.fixture', 'grid-asleep.json'); } catch {} }
  // A second machine, online, whose billing-svc has no session (api.js pairedFixture).
  if (v === 'paired') { try { localStorage.setItem('gf.fixture.paired', 'online'); } catch {} }
  const real = window.fetch.bind(window);
  const json = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  window.fetch = async (u, o) => {
    const s = String((u && u.url) || u);
    // The fixture holds one proposal, and the first page opens it as a sheet by itself: every row
    // but the ones about it reads the sea with none waiting ('asks' keeps it).
    if (/fixtures\\/jarvis\\.json/.test(s) && v !== 'asks') return json({ ...await (await real(u, o)).json(), pending: [] });
    if (/fixtures\\/projects\\.json/.test(s) && (v === 'more' || v === 'accent')) {
      const j = await (await real(u, o)).json();
      const base = j.projects.find(p => p.name === 'acme-web') || j.projects[0];
      const name = v === 'more' ? 'acme-docs' : 'señal';
      j.projects.push({ ...base, name, socket: 'cf-' + name, path: '/Users/you/gf-demo/' + name });
      return json(j);
    }
    // 'late': the same fleets, arriving on a later poll than the first, as a paired machine's do.
    const edge = v === 'edge' || (v === 'late' && performance.now() > 2500);
    if (/fixtures\\/projects\\.json/.test(s) && (v === 'blank' || v === 'lots' || edge)) {
      const j = await (await real(u, o)).json();
      const base = j.projects.find(p => p.name === 'acme-web') || j.projects[0];
      for (const name of v === 'blank' ? ['', '   ', '@vm'] : edge ? EDGE : LOTS) j.projects.push({ ...base, name, socket: 'cf-' + (name.trim() || 'blank'), path: '/Users/you/gf-demo/' + name });
      return json(j);
    }
    if (/fixtures\\/grid-acme-api\\.json/.test(s) && v === 'dense') {
      const j = await (await real(u, o)).json();
      const t = j.cards[1];
      const st = ['working', 'ready', 'working', 'idle', 'asleep', 'parked', 'working', 'ready', 'need-you', 'asleep', 'working', 'ready'];
      j.cards = [j.cards[0]].concat(LONG.map((n, i) => ({ ...t, name: n, lead: false, status: st[i % st.length], age: 60 * i })));
      return json(j);
    }
    // 'nolead': acme-api's lead hibernated, to hold a drawn lead up against. 'leadfail': the read
    // a lead's start begins with fails for the fleets with no session (the sea's own read of them
    // falls back to none, adapter.js within), so the start says why.
    if (/fixtures\\/grid-acme-api\\.json/.test(s) && v === 'nolead') {
      const j = await (await real(u, o)).json();
      j.cards[0].asleep = true;
      return json(j);
    }
    if (/fixtures\\/grid-empty\\.json/.test(s) && v === 'leadfail') return new Response('', { status: 500 });
    if (/fixtures\\/grid-acme-api\\.json/.test(s) && (v === 'accent' || v === 'need')) {
      const j = await (await real(u, o)).json();
      if (v === 'accent') j.cards[j.cards.length - 1].name = 'diseño-api';
      if (v === 'need') { j.cards[1].status = 'need-you'; j.cards[4].status = 'need-you'; }
      return json(j);
    }
    return real(u, o);
  };
})();`;

const sorted = (a) => [...a].sort();
const byKey = (o) => Object.fromEntries(Object.entries(o).sort(([a], [z]) => (a < z ? -1 : 1)));

let b = null, srv = null;
try {
  srv = await serveDir(WEB);
  for (const [size, opts] of [['phone', { width: 393, height: 852, scale: 2, mobile: true }],
                              ['desk', { width: 1440, height: 900, scale: 1, mobile: false }]]) {
    try { b = await wholeApp(launch(opts)); }
    catch (e) {
      if (/no chrome/i.test(String(e && e.message))) { skipGroup('the sea', 'no chrome to draw it in'); done(0); }
      throw e;
    }
    await b.call('Page.enable', {});
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const until = async (fn, ms = 8000, ...a) => {
      const end = Date.now() + ms;
      for (;;) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(80); }
    };
    // Opens the first page on a variant, unlocked as a person unlocks it, and waits for the sea to
    // have every fleet it is going to have (the rollups land one after the other).
    // Every open is a new document, by way of a blank page: a navigation to the address already
    // open differs from it only after the #, and Chrome takes that as a jump within the page and
    // loads nothing. The reduced-motion row read the page a row before had marked hidden, and
    // said "nothing runs" whatever the reduced-motion rule did.
    //   EACH STEP WAITS FOR ITS DOCUMENT, AND THE STORAGE IS EMPTIED WITH NO APP RUNNING.
    // Page.navigate answers before the page it asked for has replaced the one before, so a read
    // straight after it can be a read of the page being left. And the storage was cleared under the
    // app itself, 300 ms into its load, so what the app wrote after that was there for the next one:
    // on the way out its pagehide writes its history back to sessionStorage (web/ui/history.js),
    // every time. Now the storage is emptied on a page of the app's origin with no app on it (a 404:
    // the worker keeps only an ok answer, and gives the shell only when the network fails), and the
    // app is loaded once, after that. Addresses are compared without the place after the #, which
    // the app keeps and may rewrite as it lands.
    //   An open on a slow runner once drew "no sea" and said nothing more; a fixture read held 16 s
    // gives that message, and a page started on the last one's storage does not. So the message
    // now says what the page was doing, and a navigation that never arrives says what it answered
    // (a 404 answers with an errorText and still arrives, so that alone is not the test), and
    // every document the tab committed after it was sent. A navigation can arrive and be gone
    // again before the first read: an earlier one still in flight commits over it a few ms later,
    // and the tab is never seen where it was sent (`reload`, below, is the case that did this).
    const commits = [];
    b.onEvent((m, p) => { if (m === 'Page.frameNavigated' && p.frame && !p.frame.parentId) commits.push(p.frame); });
    const committed = (from, r) => {
      const went = commits.slice(from).map((f) => (r && r.loaderId && f.loaderId === r.loaderId ? `${f.url} (this navigation)` : f.url));
      return went.length ? went.join(', then ') : 'nothing';
    };
    const reach = async (to) => {
      const from = commits.length;
      const r = await b.call('Page.navigate', { url: to });
      if (!(await until((h) => location.href.split('#')[0] === h.split('#')[0], 10000, to))) {
        const at = await b.evaluate(() => location.href).catch(() => 'nowhere that answered');
        throw new Error(`${size}: the tab never reached ${to}: it is at ${at}; the navigation answered `
          + `${r && r.errorText ? r.errorText : 'with no error'}, and the tab committed ${committed(from, r)}`);
      }
    };
    const open = async (variant = '', { keep = false } = {}) => {
      const url = `${srv.base}/index.html${variant ? `?sea=${variant}` : ''}#/`;
      await reach('about:blank');
      if (!keep) {
        await reach(`${srv.base}/no-app-here`);
        await b.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} return null; });
      }
      await reach(url);
      await land(variant || 'default');
    };
    // A RELOAD IS A NAVIGATION, AND THE STEP AFTER IT WAITS FOR IT LIKE ANY OTHER. It was asked of
    // the page (`location.reload()`, not awaited), and the next step was an open, whose first
    // navigation (about:blank) then raced it. Which one won was decided by the order the browser
    // heard them in, 2 to 3 ms apart on an idle desk. Reload first: about:blank cancelled it, and
    // the rows below read a fresh load, never the reload they are named for. Reload second (the
    // page's request reaches the browser late when its renderer is starved): about:blank committed
    // and the reload committed over it 5 ms later, so no 80 ms read ever saw about:blank, and the
    // open gave up after 10 s "at index.html#/" with a navigation that had answered no error. Seen
    // on two CI legs, each at this step. With the renderer throttled 20 times, 7 of 20 such pairs
    // ended on the reloaded page.
    //   Now the reload is the browser's own (Page.reload, as a person's reload button is), the old
    // document is marked first, and the step waits for a document without that mark and then for
    // its sea, as an open does. Nothing else is in flight when the next open starts, and the rows
    // read the page the reload drew.
    const reload = async () => {
      await b.evaluate(() => { window.__seaDoc = 'before the reload'; return null; });
      const from = commits.length;
      await b.call('Page.reload', {});
      if (!(await until(() => !window.__seaDoc, 10000))) {
        const at = await b.evaluate(() => `${location.href} (${window.__seaDoc || 'unmarked'})`).catch(() => 'nowhere that answered');
        throw new Error(`${size}: the reload never replaced the page: it is at ${at}, and the tab committed ${committed(from)}`);
      }
      await land('default, reloaded');
    };
    // The page the tab is on draws its sea, settles, and is marked.
    const land = async (label) => {
      // THE WAIT IS FOR WHAT EVERY ROW BELOW READS, AND IT SAYS SO WHEN IT RUNS OUT. `until` answers
      // null on a timeout, and this one's answer went unread: a page that drew no sea in time went
      // on, and the first row to touch the camera died on `null.style` — a TypeError that names an
      // element and says nothing of why it is not there. Seen on a starved runner, where the whole
      // check ran twice as long as on a desk. A fixture read held 16 s reproduces it every time.
      const drawn = await until(() => {
        const e = [...document.querySelectorAll('.auth-card button')].find(x => /without it/i.test(x.textContent));
        if (e) e.click();
        return !!document.querySelector('.sea-map .sea-stage:not(.sk) .sea-flag');
      }, 15000);
      if (!drawn) {
        // What the page was doing, so the next time this happens it names its own cause: whether
        // the app ran at all, whether its fixture reads came back, and what it shows instead.
        const seen = await b.evaluate(() => {
          const what = document.querySelector('.auth-card') ? 'the lock' : document.querySelector('.sea-stage.sk') ? 'a sea still a skeleton' : document.querySelector('.sea-map') ? 'a sea with no fleet' : 'no sea';
          const fx = performance.getEntriesByType('resource').filter((e) => e.name.includes('/fixtures/'));
          const slowest = fx.reduce((m, e) => Math.max(m, Math.round(e.duration)), 0);
          const text = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
          return `${what} (${location.pathname}${location.search}, ${document.readyState}, ${document.querySelectorAll('body *').length} elements, `
            + `${navigator.serviceWorker && navigator.serviceWorker.controller ? 'a worker in control' : 'no worker in control'}, `
            + `${fx.length} fixture reads back, the slowest ${slowest} ms; it reads: "${text}")`;
        }).catch(() => 'a page that did not answer');
        throw new Error(`${size}: the first page drew no sea with a fleet on it within 15 s (${label}): ${seen}`);
      }
      // Settled: the count of boats has not changed for a moment, and the camera is not flying.
      let last = -1;
      for (let i = 0; i < 40; i++) {
        const n = await b.evaluate(() => document.querySelectorAll('.sea-map a.fboat').length + ':' + document.querySelectorAll('.sea-map .sea-flag').length);
        if (n === last && !(await b.evaluate(() => document.querySelector('.sea-map[data-moving]')))) break;
        last = n; await sleep(250);
      }
      // A mark on this document: a row that goes "back" can then tell the sea's own entry from
      // a load of whatever page came before, which also shows a whole sea, from the start.
      await b.evaluate(() => { window.__seaDoc = 'this page'; return null; });
    };
    const samePage = () => b.evaluate(() => window.__seaDoc || 'another page');
    const state = () => b.evaluate(() => ({
      near: document.querySelector('.sea-map')?.classList.contains('near') || false,
      entry: (history.state && history.state.sea) || '',
      hud: document.querySelector('.sea-hud .sea-hud-name .ellipsis')?.textContent || '',
    }));
    // Every fleet's and every boat's place in the world: its own inline left/top, which only the
    // data writes. A camera move changes the world's transform and nothing here.
    const places = () => b.evaluate(() => Object.fromEntries([...document.querySelectorAll('.sea-world .sea-flag, .sea-world a.fboat')]
      .map(el => [`${el.dataset.project}/${el.dataset.session || ''}`, `${el.style.left},${el.style.top}`])));
    const cells = () => b.evaluate(() => Object.fromEntries([...document.querySelectorAll('.sea-world .sea-fleet')].map(el => [el.dataset.project, el.dataset.cell])));
    const unmoved = (a, z) => { const moved = Object.keys(a).filter(k => k in z && a[k] !== z[k]); return moved.length ? moved.slice(0, 3).join(', ') : 'none moved'; };
    const key = async (k, mods = 0) => {
      const code = { Escape: 27, Enter: 13, Tab: 9 }[k] || (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0);
      for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, windowsVirtualKeyCode: code, modifiers: mods, ...(type === 'keyDown' && k === 'Enter' ? { text: '\r' } : {}), ...(type === 'keyDown' && k.length === 1 && !mods ? { text: k } : {}) });
    };
    const type = async (text) => {
      await b.evaluate(() => { const i = document.querySelector('.sea-search'); i.focus(); i.select(); return null; });
      await b.call('Input.insertText', { text });
      await sleep(700);                    // the search's own wait (220 ms) and a flight
      await until(() => !document.querySelector('.sea-map[data-moving]'), 3000);
    };
    const running = () => b.evaluate(() => {
      const m = document.querySelector('.sea-map');
      return document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.target && m && m.contains(a.effect.target)).length;
    });

    // ── every project a fleet, every session a boat ─────────────────────────────────────────
    await open();
    const want = await b.evaluate(async () => {
      const api = await import('./api.js');
      const ps = (await api.getProjects()).projects;
      const out = { projects: ps.map(p => p.name), boats: [] };
      for (const p of ps) {
        const g = await api.getGrid(p.name);
        for (const c of g.cards || []) out.boats.push({ project: p.name, name: c.name, lead: !!c.lead });
      }
      return out;
    });
    const fixtureNames = JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', 'projects.json'), 'utf8')).projects.map(p => p.name);
    is(`${size}: the data has the fixture's projects (the rows below ask of something)`, sorted(fixtureNames), sorted(want.projects));
    is(`${size}: every project is a fleet on the sea`, sorted(want.projects),
       sorted(await b.evaluate(() => [...document.querySelectorAll('.sea-world .sea-flag')].map(n => n.dataset.project))));
    is(`${size}: ...its flag a button named for it`, [],
       await b.evaluate(() => [...document.querySelectorAll('.sea-world .sea-flag')]
         .filter(n => n.tagName !== 'BUTTON' || !(n.getAttribute('aria-label') || '').startsWith(n.dataset.project)).map(n => n.dataset.project)));
    is(`${size}: ...and a fleet's size follows its sessions (one boat each)`, 'yes',
       await b.evaluate(() => [...document.querySelectorAll('.sea-world .sea-fleet')].every(f => f.querySelectorAll('a.fboat').length ===
         Number((/(\d+) sessions?/.exec(f.querySelector('.sea-flag').getAttribute('aria-label')) || [0, 0])[1])) ? 'yes' : 'no'));
    is(`${size}: the data has sessions to draw`, true, want.boats.length >= 10);
    // Every fleet has its lead (sea.jsx fleetsOf): one with no lead session is drawn one, asleep,
    // so the sea's boats are the data's and a lead for each fleet the data gives none.
    const noLead = want.projects.filter(p => !want.boats.some(x => x.project === p && x.lead));
    is(`${size}: the data has fleets with no lead (the rows about a drawn lead ask of something)`, true, noLead.length >= 2);
    const drawn = [...want.boats, ...noLead.map(p => ({ project: p, name: 'master', lead: true }))];
    is(`${size}: every session is a boat, and every fleet with no lead session has its lead drawn`, sorted(drawn.map(x => `${x.project}/${x.name}`)),
       sorted(await b.evaluate(() => [...document.querySelectorAll('.sea-world a.fboat')].map(n => `${n.dataset.project}/${n.dataset.session}`))));
    is(`${size}: ...each a link to its own chat`, [],
       await b.evaluate(() => [...document.querySelectorAll('.sea-world a.fboat')]
         .filter(n => n.getAttribute('href') !== `#/p/${encodeURIComponent(n.dataset.project)}/s/${encodeURIComponent(n.dataset.session)}`).map(n => n.dataset.session)));
    // From the whole sea, where the boats take no tap: still in the reader's reach, by name.
    is(`${size}: ...each named for a reader from the whole sea: its name, its fleet and its state`, [],
       await b.evaluate((boats) => boats.filter(x => {
         const n = [...document.querySelectorAll('.sea-world a.fboat')].find(a => a.dataset.project === x.project && a.dataset.session === x.name);
         if (!n) return true;
         const l = n.getAttribute('aria-label') || '', cs = getComputedStyle(n);
         return !l.startsWith(x.lead ? 'lead' : x.name) || !l.includes(x.project) || n.closest('[aria-hidden="true"]') || cs.visibility === 'hidden' || cs.display === 'none' || !n.getClientRects().length;
       }).map(x => `${x.project}/${x.name}`), drawn));
    is(`${size}: from the whole sea the camera is far, and a boat takes no Tab stop`, 'far 0',
       await b.evaluate(() => `${document.querySelector('.sea-map').classList.contains('far') ? 'far' : 'near'} ${[...document.querySelectorAll('a.fboat')].filter(a => a.tabIndex >= 0).length}`));
    // From the whole sea a boat is big enough to tell its colour from its neighbour's, and no fleet
    // is fitted off the edge. An upright screen draws the sea upright (sea-layout.js cellCenter):
    // laid out wide, the fixture's five fleets in two rows were fitted into a band a fifth of a
    // phone's height, and a boat was drawn eleven pixels long.
    const wholeSea = () => b.evaluate(() => {
      const w = Math.min(...[...document.querySelectorAll('.sea-world a.fboat:not(.big) svg')].map(n => n.getBoundingClientRect().width));
      const v = document.querySelector('.sea-stage').getBoundingClientRect();
      const off = [...document.querySelectorAll('.sea-world .sea-flag, .sea-world a.fboat')].filter((n) => {
        const r = n.getBoundingClientRect();
        return r.left < v.left - 1 || r.right > v.right + 1 || r.top < v.top - 1 || r.bottom > v.bottom + 1;
      }).length;
      return `${w >= 20 ? 'boats big enough' : `boats ${Math.round(w)}px`}, ${off ? `${off} off screen` : 'all on screen'}`;
    });
    is(`${size}: from the whole sea a boat is drawn at least 20 pixels long, and every fleet is on screen`, 'boats big enough, all on screen', await wholeSea());
    is(`${size}: each count says its state in words, not by its colour alone`, [],
       await b.evaluate(() => [...document.querySelectorAll('.sea-chips button')].filter(n => !(n.querySelector('small')?.offsetWidth > 0)).map(n => n.className)));
    if (size === 'phone') {
      // Turned on its side, the sea turns with it: the camera is put back on the whole sea, which
      // still fits, and turned upright again every fleet and boat is where it was.
      const up = await places(), cu = await cells();
      await b.viewport(852, 393);
      await sleep(500); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000); await sleep(200);
      is('phone: turned on its side, the sea turns and the camera fits it again', 'all on screen', (await wholeSea()).split(', ')[1]);
      is('phone: ...every fleet keeps its cell', byKey(cu), byKey(await cells()));
      await b.viewport(393, 852);
      await sleep(500); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000); await sleep(200);
      is('phone: ...and turned upright again, every fleet and boat is where it was', 'none moved', unmoved(up, await places()));
      is('phone: ...with the whole sea in view', 'boats big enough, all on screen', await wholeSea());
      // Close up, turned: the fleet moved with the sea, and the camera goes where the fleet went,
      // exactly where a tap on it at that size puts it. (From the whole sea an untouched camera
      // follows the fleets by itself, so the rows above pass without the turn's own refit; and
      // "the fleet is in view" passed too, the old camera happening to frame the moved fleet.)
      const camAt = () => b.evaluate(() => `${document.querySelector('.sea-hud .sea-hud-name .ellipsis')?.textContent || 'no fleet'} ${document.querySelector('.sea-world').style.transform}`);
      const goIn = async () => {
        await b.evaluate(() => { document.querySelector('.sea-flag[data-project="acme-api"]').click(); return null; });
        await sleep(200); await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
      };
      const settle = async () => { await sleep(500); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000); await sleep(200); };
      await goIn();
      const upright = await camAt();
      await b.viewport(852, 393); await settle();
      const turned = await camAt();
      await b.viewport(393, 852); await settle();
      is('phone: close up and turned there and back, the camera is where it was', upright, await camAt());
      await b.viewport(852, 393);
      await open(); await goIn();
      is('phone: turned close up, the camera is where a tap on that fleet puts it at that size', await camAt(), turned);
      await b.viewport(393, 852);
      await open();
    }

    // ── places that never move ──────────────────────────────────────────────────────────────
    const p0 = await places(), c0 = await cells();
    await reload();
    is(`${size}: after a reload every fleet and boat stands where it stood`, 'none moved', unmoved(p0, await places()));
    is(`${size}: ...in the same places on the sea`, c0, await cells());
    // The same browser, a project more: the cells this browser gave are kept (sea-layout.js
    // place(names, memory)), so the newcomer settles around them. Opened WITHOUT clearing the
    // storage, which is the memory; a fresh browser lays out the new set from scratch.
    await open('more', { keep: true });
    const c1 = await cells(), p1 = await places();
    is(`${size}: a project added is a fleet`, true, !!c1['acme-docs']);
    is(`${size}: ...every fleet that was there keeps its cell`, c0, Object.fromEntries(Object.keys(c0).map(k => [k, c1[k]])));
    is(`${size}: ...and no fleet or boat moves for it`, 'none moved', unmoved(p0, p1));
    is(`${size}: ...which takes a place of its own`, 'free', c1['acme-docs'] && !Object.entries(c1).some(([k, v]) => k !== 'acme-docs' && v === c1['acme-docs']) ? 'free' : `shares ${c1['acme-docs']}`);
    // The memory those places come from is written in the clear, before the passkey: it holds a
    // place for every fleet and the name of none (sea.jsx keyOf; src/listcache.js seals the list).
    is(`${size}: ...the places this browser keeps are one per fleet, and name none of them`, `${Object.keys(c1).length} kept, no name`,
      await b.evaluate((names) => {
        let kept = {};
        try { kept = JSON.parse(localStorage.getItem('gf.sea.at') || '{}'); } catch {}
        const text = JSON.stringify(kept), named = names.filter(n => text.includes(n));
        return `${Object.keys(kept).length} kept, ${named.length ? `names ${named.join(' ')}` : 'no name'}`;
      }, Object.keys(c1)));

    // ── the camera: in by a tap or ⏎, back by Esc or back ───────────────────────────────────
    await open();
    const flag = (p) => b.evaluate((x) => { document.querySelector(`.sea-flag[data-project="${x}"]`)?.click(); return null; }, p);
    // Partway through the flight (420 ms), at the render that marks the camera close: the sea says
    // it is flying, and the boats hold their bob while the camera moves. READ AT THAT RENDER, NOT AT
    // A FIXED TIME, AND WITH A FLIGHT THAT HAS A MIDDLE.
    //   The class is set by the flight's own frames (sea.jsx apply, once the scale passes closeAt,
    // then setNear and a render), while data-moving is set by the tap itself; read 150 ms after the
    // tap, a slow runner's first frames had not come yet and the row said "flying far" of a flight
    // that went on to land as it should. So the read waits for the class to change (a
    // MutationObserver, which runs before the next frame can end the flight), and gives up at 3 s
    // with whatever is there.
    //   And the flight is told its time by its frames, not by the wall: its nth frame is given n × 50
    // ms since the tap, so it is nine frames long however late each one comes. On the wall's time a
    // frame later than the whole flight (macOS runners have drawn frames 500 ms late) is the whole
    // flight: the camera lands, data-moving goes, and only then does the render that says near
    // come, so the row read "still near 20 bobbing" of a camera that never was close and moving at
    // once. That is a flight with no middle, not a sea that bobs in flight; the frames are what is
    // asked about here, so they are what is held.
    //   The second flight runs with every frame held 500 ms, longer than the flight: the 150 ms read
    // said "flying far" of it, and the wait on the wall's time said "still near".
    const inFlight = (late) => b.evaluate(async (late) => {
      const m = document.querySelector('.sea-map'), raf = window.requestAnimationFrame;
      const t0 = performance.now(), nth = new Map();
      window.requestAnimationFrame = (cb) => {
        const n = (nth.get(cb) || 0) + 1;
        nth.set(cb, n);
        const go = () => raf.call(window, () => cb(t0 + n * 50));
        return late ? setTimeout(go, late) : go();
      };
      const read = () => {
        const bobs = document.getAnimations().filter(a => a.effect?.target?.closest?.('.fship'));
        return `${m.hasAttribute('data-moving') ? 'flying' : 'still'} ${m.classList.contains('near') ? 'near' : 'far'} ${bobs.filter(a => a.playState === 'running').length} bobbing`;
      };
      try {
        return await new Promise((done) => {
          const end = () => { o.disconnect(); clearTimeout(cap); done(read()); };
          const o = new MutationObserver(() => { if (m.classList.contains('near')) end(); });
          const cap = setTimeout(end, 3000);
          o.observe(m, { attributes: true, attributeFilter: ['class'] });
          document.querySelector('.sea-flag[data-project="acme-api"]').click();
        });
      } finally { window.requestAnimationFrame = raf; }
    }, late);
    is(`${size}: in flight the sea says so, and no boat bobs while the camera moves, with every frame of the flight 500 ms late`, 'flying near 0 bobbing', await inFlight(500));
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    await open();
    is(`${size}: in flight the sea says so, and no boat bobs while the camera moves`, 'flying near 0 bobbing', await inFlight(0));
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    let s = await state();
    is(`${size}: a tap on a fleet's flag flies the camera to it`, { near: true, entry: 'acme-api', hud: 'acme-api' }, s);
    is(`${size}: ...close up, its boats take a Tab stop each`, want.boats.filter(x => x.project === 'acme-api').length,
       await b.evaluate(() => [...document.querySelectorAll('a.fboat[data-project="acme-api"]')].filter(a => a.tabIndex === 0).length));
    is(`${size}: ...and the bar under the search opens its project`, '#/p/acme-api',
       await b.evaluate(() => document.querySelector('.sea-hud a.sea-open')?.getAttribute('href') || ''));
    is(`${size}: ...the world under the camera did not move`, 'none moved', unmoved(p0, await places()));
    await b.evaluate(() => { document.activeElement?.blur(); return null; });
    await key('Escape');
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.far'), 3000);
    is(`${size}: Esc comes back to the whole sea, and leaves its entry`, { near: false, entry: '', hud: '' }, await state());
    is(`${size}: ...an entry of the sea's own, so the page is the one it was`, 'this page', await samePage());
    // Gone back past the page (no entry of its own): the rows below need a sea to ask, so it is
    // opened again rather than every later row failing on a blank page.
    if (await samePage() !== 'this page') await open();
    await b.evaluate(() => { document.querySelector('.sea-flag[data-project="toolbox"]').focus(); return null; });
    await key('Enter');
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    is(`${size}: ⏎ on a focused flag flies in too`, { near: true, entry: 'toolbox', hud: 'toolbox' }, await state());
    await b.evaluate(() => { history.back(); return null; });
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.far'), 3000);
    is(`${size}: ...and the back button comes back`, { near: false, entry: '', hud: '' }, await state());
    is(`${size}: ...without leaving the page`, 'this page', await samePage());
    if (await samePage() !== 'this page') await open();

    // ── the search ──────────────────────────────────────────────────────────────────────────
    const whole = await b.evaluate(() => document.querySelector('.sea-world').style.transform);
    await type('toolbox');
    is(`${size}: the search finds a project, and flies to it`, { near: true, entry: 'toolbox', hud: 'toolbox' }, await state());
    await type('api-fix');
    is(`${size}: ...a session, ringed in its fleet`, 'acme-api acme-api/api-fix',
       `${(await state()).entry} ${await b.evaluate(() => { const f = document.querySelector('a.fboat.found'); return f ? `${f.dataset.project}/${f.dataset.session}` : 'none'; })}`);
    const st0 = await b.evaluate(() => { const r = document.querySelector('.sea-stage').getBoundingClientRect(); return `${r.top},${r.height}`; });
    await type('ACME');
    is(`${size}: ...several, as a list over the map, any case`, ['acme-api', 'acme-web'],
       sorted(await b.evaluate(() => [...document.querySelectorAll('.sea-found .sea-hit .grow')].map(n => n.textContent.trim()))));
    is(`${size}: ...a list that pushes nothing`, st0,
       await b.evaluate(() => { const r = document.querySelector('.sea-stage').getBoundingClientRect(); return `${r.top},${r.height}`; }));
    is(`${size}: ...and a reader is told how many`, '2 matches', await b.evaluate(() => document.querySelector('.sea-sr')?.textContent || ''));
    await b.evaluate(() => { const i = document.querySelector('.sea-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); return null; });
    await sleep(200);
    await until(() => !document.querySelector('.sea-map[data-moving]'), 3000);
    // Several matches are framed together, with no entry of their own: the words gone, the
    // camera goes back to the whole sea rather than staying on what they found.
    is(`${size}: ...and cleared, the camera is back on the whole sea`, whole,
       await b.evaluate(() => document.querySelector('.sea-world').style.transform));
    await open('accent');
    await type('senal');
    is(`${size}: a name typed without its accent finds it`, 'señal', (await state()).entry);
    await type('DISENO');
    is(`${size}: ...a session's too, any case`, 'acme-api/diseño-api',
       await b.evaluate(() => { const f = document.querySelector('a.fboat.found'); return f ? `${f.dataset.project}/${f.dataset.session}` : 'none'; }));

    // ── the states' counts: lit, dimmed, cleared ────────────────────────────────────────────
    await open();
    const chips = await b.evaluate(() => [...document.querySelectorAll('.sea-chips button')].map(c => ({
      look: ([...c.classList].find(k => k.startsWith('lk-')) || '').slice(3), n: Number((/^\d+/.exec(c.getAttribute('aria-label') || '') || [-1])[0]),
      boats: document.querySelectorAll(`a.fboat.${[...c.classList].find(k => k.startsWith('lk-'))}`).length })));
    is(`${size}: there are states to count`, true, chips.length >= 2);
    is(`${size}: each state's count is its boats`, chips.map(c => `${c.look} ${c.boats}`), chips.map(c => `${c.look} ${c.n}`));
    const pick = chips.find(c => c.look === 'work') || chips[0];
    const total = drawn.length;
    const pAt = await places(), camAt = await b.evaluate(() => document.querySelector('.sea-world').style.transform);
    await b.evaluate((lk) => { document.querySelector(`.sea-chips button.lk-${lk}`).click(); return null; }, pick.look);
    await sleep(300);
    const lit = await b.evaluate((lk) => ({
      lit: [...document.querySelectorAll('a.fboat.lit')].map(a => [...a.classList].includes(`lk-${lk}`) ? lk : 'other'),
      dim: [...document.querySelectorAll('a.fboat.dim')].filter(a => ![...a.classList].includes(`lk-${lk}`)).length,
      pressed: document.querySelector(`.sea-chips button.lk-${lk}`).getAttribute('aria-pressed'),
      cam: document.querySelector('.sea-world').style.transform,
    }), pick.look);
    is(`${size}: a tap on a count lights that state's boats, and only those`, Array(pick.n).fill(pick.look), lit.lit);
    is(`${size}: ...and dims the rest`, total - pick.n, lit.dim);
    is(`${size}: ...says it is pressed`, 'true', lit.pressed);
    is(`${size}: ...and moves nothing: not a boat, not the camera`, `none moved ${camAt}`, `${unmoved(pAt, await places())} ${lit.cam}`);
    await b.evaluate((lk) => { document.querySelector(`.sea-chips button.lk-${lk}`).click(); return null; }, pick.look);
    await sleep(300);
    is(`${size}: a second tap clears it`, '0 0 false',
       await b.evaluate((lk) => `${document.querySelectorAll('a.fboat.lit').length} ${document.querySelectorAll('a.fboat.dim').length} ${document.querySelector(`.sea-chips button.lk-${lk}`).getAttribute('aria-pressed')}`, pick.look));

    // ── a fleet that needs the owner, seen from far ─────────────────────────────────────────
    await open('need');
    is(`${size}: a fleet that needs the owner glows, flares and says how many, from the whole sea`, 'acme-api glow flare 2',
       await b.evaluate(() => [...document.querySelectorAll('.sea-world .sea-fleet.need')].map(f =>
         `${f.dataset.project} ${f.querySelector('.sea-glow') ? 'glow' : '-'} ${f.querySelector('.flag-flare') ? 'flare' : '-'} ${f.querySelector('.flag-need')?.textContent || '-'}`).join(' | ')));
    is(`${size}: ...and says so to a reader`, true, await b.evaluate(() => /2 need you/.test(document.querySelector('.sea-flag[data-project="acme-api"]')?.getAttribute('aria-label') || '')));
    is(`${size}: ...a fleet that does not, none of it`, 0, await b.evaluate(() => document.querySelectorAll('.sea-fleet:not(.need) .sea-glow, .sea-fleet:not(.need) .flag-flare').length));

    // ── the counts' row ends in a fade, never a word cut by a box ───────────────────────────
    // A phone's line holds three counts at most, and the row scrolls sideways for the rest. What
    // shows of each count is the question: one that stops before the row ends is whole, one that
    // runs past the end must run on under a fade (more this way), and none may lie under the
    // proposals' button. "Just fin" cut square by the button, and the next count hidden behind
    // it, read as a broken screen. THE FADE IS ASKED OF THE STYLE, a mask whose last stop is
    // clear at the right, so a row that fades only its left does not pass for one that fades its
    // right.
    const cuts = () => b.evaluate(() => {
      const row = document.querySelector('.sea-chips');
      if (!row) return 'no row';
      const R = row.getBoundingClientRect();
      const btn = document.querySelector('.sea-page > .proposal-slot .proposal-return');
      const B = btn && btn.getClientRects().length ? btn.getBoundingClientRect() : null;
      const cs = getComputedStyle(row);
      const fades = /^linear-gradient\(to right, .*rgba\(0, 0, 0, 0\)\)$/.test(String(cs.maskImage || cs.webkitMaskImage || 'none').trim());
      const bad = [];
      for (const c of row.querySelectorAll('.lg')) {
        const q = c.getBoundingClientRect(), word = c.textContent.replace(/\s+/g, ' ').trim();
        if (q.left >= R.right - 1 || q.right <= R.left + 1) continue;     // scrolled out of sight
        if (B && Math.min(q.right, R.right) > B.left && q.left < B.right && q.bottom > B.top && q.top < B.bottom) bad.push(`"${word}" under the button`);
        else if (q.right > R.right + 1 && !fades) bad.push(`"${word}" cut square at ${Math.round(R.right)}`);
      }
      return bad.join(', ') || 'none cut';
    });
    is(`${size}: a count that runs past the end of its row runs on under a fade, never cut square`, 'none cut', await cuts());

    // ── the list's actions, where each lives now ────────────────────────────────────────────
    await open();
    is(`${size}: the assistant is a row of the menu on the first page too, and opens its panel over the sea`, true,
      await b.evaluate(() => { document.querySelector('.side .as-entry')?.click(); return null; }) ?? !!(await until(() => !!document.querySelector('.assistant .console input'), 5000)));
    await b.evaluate(() => { document.querySelector('.assistant .as-head .x')?.click(); return null; });
    await until(() => !document.querySelector('.assistant'), 3000);
    is(`${size}: the accounts line is in the menu`, true, await b.evaluate(() => !!document.querySelector('nav.side .usage')));
    is(`${size}: nothing of the list is left`, 0, await b.evaluate(() => document.querySelectorAll('.board, .home-agent, .quiet-toggle').length));
    await b.evaluate(() => { document.querySelector('a.fboat[data-session="api-fix"]').focus(); return null; });
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    is(`${size}: a boat's card shows on focus (the ship tip), as it did on the list`, true, !!(await until(() => !!document.querySelector('.ship-tip'), 2000)));
    is(`${size}: ...and focusing a boat flies to its fleet`, 'acme-api', (await state()).entry);
    if (size === 'desk') {
      await b.evaluate(() => { document.querySelector('.sea-flag[data-project="acme-api"]').focus(); return null; });
      await key('s', 2);
      is('desk: Ctrl-s on a fleet opens its project page', '#/p/acme-api', await until(() => /^#\/p\/[^/]+$/.test(location.hash) && location.hash, 3000));
      await open();
      await b.evaluate(() => { document.activeElement?.blur(); return null; });
      await key('1');
      is('desk: 1 opens the first project\'s lead', true, !!(await until(() => /^#\/p\/[^/]+\/s\/[^/]+$/.test(location.hash), 3000)));
      // Tab reads as the eye does: the search, the counts, then the fleets.
      await open();
      await b.evaluate(() => { document.querySelector('.sea-chips button:last-child').focus(); return null; });
      await key('Tab');
      is('desk: Tab goes from the counts to the fleets', 'sea-flag', await b.evaluate(() => document.activeElement?.className || ''));
    }

    // ── motion ──────────────────────────────────────────────────────────────────────────────
    await open('need');
    await sleep(600);
    const idle = await running();
    is(`${size}: idle, the sea moves (the water, the boats, the flare)`, true, idle > 0 || idle);
    await b.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      return null;
    });
    await sleep(200);
    is(`${size}: ...hidden, nothing on it runs`, 0, await running());
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open('need');
    await sleep(600);
    is(`${size}: under reduced motion nothing runs`, 0, await running());
    await flag('acme-api');
    await sleep(120);
    is(`${size}: ...and a tap still goes in, as a cut`, { near: true, entry: 'acme-api', hud: 'acme-api' }, await state());
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    // ── every flag whole, with a margin ───────────────────────────────────────────────────────
    // A fleet is its flag as much as its boats: the fitted sea frames each flag whole and 15 px or
    // more clear of the stage and the bar (the fit keeps 16, less a rounding). Asked of a sea whose
    // outermost fleets are nearly all flag ('edge': boatless fleets with long names on paired
    // machines), and of one where they come in on a later read ('late'), as a paired machine's do:
    // the camera that follows a new fleet asked of its box alone, and a boatless box is nothing.
    const framed = () => b.evaluate(() => {
      const v = document.querySelector('.sea-stage').getBoundingClientRect();
      const top = document.querySelector('.sea-bar')?.getBoundingClientRect().bottom ?? v.top;
      const out = [];
      for (const n of document.querySelectorAll('.sea-world .sea-flag')) {
        if (+getComputedStyle(n).opacity < 0.05) continue;          // crowded out: not drawn
        const r = n.getBoundingClientRect();
        const m = Math.min(r.left - v.left, v.right - r.right, r.top - top, v.bottom - r.bottom);
        if (m < 15) out.push(`${n.dataset.project} ${Math.round(m)}px`);
      }
      return out;
    });
    // The case is the one asked of: the flag nearest the left edge is wider than its fleet's boats.
    const leftFlag = () => b.evaluate(() => {
      const fl = [...document.querySelectorAll('.sea-world .sea-flag')].filter(n => +getComputedStyle(n).opacity >= 0.05);
      const n = fl.reduce((a, z) => (z.getBoundingClientRect().left < a.getBoundingClientRect().left ? z : a));
      const boats = [...n.closest('.sea-fleet').querySelectorAll('a.fboat')].map(a => a.getBoundingClientRect());
      const w = boats.length ? Math.max(...boats.map(r => r.right)) - Math.min(...boats.map(r => r.left)) : 0;
      return n.getBoundingClientRect().width > w ? 'wider than its boats' : `${Math.round(w)}px of boats under it`;
    });
    await open('edge');
    is(`${size}: a sea of boatless fleets with long names: the flag nearest the left edge is wider than its fleet's boats`, 'wider than its boats', await leftFlag());
    is(`${size}: ...and the whole sea frames every flag whole, 15 px or more inside the stage`, [], await framed());
    await open('late');
    const base = await b.evaluate(() => document.querySelectorAll('.sea-world .sea-flag').length);
    await until((n) => document.querySelectorAll('.sea-world .sea-flag').length > n, 12000, base);
    await sleep(400); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000); await sleep(200);
    is(`${size}: the same fleets coming in on a later read`, 'more fleets', (await b.evaluate(() => document.querySelectorAll('.sea-world .sea-flag').length)) > base ? 'more fleets' : 'none came');
    is(`${size}: ...are framed with their flags whole too`, [], await framed());

    // ── legible over the brightest water ──────────────────────────────────────────────────────
    // Every boat name and every word on a flag reads at 4.5:1 or more over the brightest water the
    // sea draws, asked of the pixels: the water alone (the world, the bar, the moon and the
    // since-you-left and permission cards hidden: each is an opaque panel over the sea, not water, and
    // its white heading read as the brightest water, 1.46:1), photographed across its cycle, its brightest pixel taken, and each
    // label's own colour laid over it (a flag's over its own ground, laid over the water). A name's
    // shadow is not counted. A label dimmed by the search is not one to read, and is left out.
    const legible = async () => {
      if (!(await until(() => document.querySelectorAll('.sea-world .fboat-name').length && document.querySelectorAll('.sea-world .sea-flag').length, 8000))) return 'no sea drawn to read';
      await b.evaluate(() => { const st = document.createElement('style'); st.id = 'sea-check-water-only'; st.textContent = '.sea-world, .sea-bar, .sea-hud, .sea-moon, .since-card, .asks-card { visibility: hidden !important; }'; document.head.append(st); return null; });
      const r = await b.evaluate(() => { const q = document.querySelector('.sea-stage').getBoundingClientRect(); return { x: q.left, y: q.top, width: q.width, height: q.height }; });
      let top = [0, 0, 0, -1];
      for (let i = 0; i < 16; i++) {
        const d = (await b.call('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } })).data;
        const px = await b.evaluate(async (d) => {
          // Decoded from bytes, not fetched from a data: URL: the page runs under the server's policy,
          // whose connect-src refuses a data: fetch, so a fetch here failed the run AND counted as the
          // page's own policy violation. A Blob made in the page is not a request and no policy sees it.
          const bin = atob(d), u8 = new Uint8Array(bin.length);
          for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
          const bmp = await createImageBitmap(new Blob([u8], { type: 'image/png' }));
          const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d');
          g.drawImage(bmp, 0, 0);
          const a = g.getImageData(0, 0, bmp.width, bmp.height).data;
          const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          let best = [0, 0, 0, -1];
          for (let k = 0; k < a.length; k += 4) {
            const L = 0.2126 * lin(a[k]) + 0.7152 * lin(a[k + 1]) + 0.0722 * lin(a[k + 2]);
            if (L > best[3]) best = [a[k], a[k + 1], a[k + 2], L];
          }
          return best;
        }, d);
        if (px[3] > top[3]) top = px;
        await sleep(300);
      }
      const got = await b.evaluate((w) => {
        document.getElementById('sea-check-water-only')?.remove();
        const rgb = (s) => {
          let m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(s);
          if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
          m = /color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?/.exec(s);
          return m ? [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]] : null;
        };
        const over = (c, under) => c.slice(0, 3).map((v, i) => c[3] * v + (1 - c[3]) * under[i]);
        const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        const L = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
        const ratio = (a, z) => { const x = L(a), y = L(z); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        const water = w.slice(0, 3);
        let worst = { r: Infinity, what: '' };
        const look = (el, ground) => {
          if (el.closest('.dim')) return;
          const c = rgb(getComputedStyle(el).color);
          if (!c) return;
          const r = ratio(over(c, ground), ground);
          if (r < worst.r) worst = { r, what: el.className || el.tagName };
        };
        for (const n of document.querySelectorAll('.sea-world .fboat-name')) look(n, water);
        for (const f of document.querySelectorAll('.sea-world .sea-flag')) {
          const bg = rgb(getComputedStyle(f).backgroundColor), ground = bg ? over(bg, water) : water;
          for (const n of f.querySelectorAll('.fleet-name, .at, .flag-n')) look(n, ground);
        }
        return { r: Math.round(worst.r * 100) / 100, what: worst.what, water: '#' + water.map(v => Math.round(v).toString(16).padStart(2, '0')).join('') };
      }, top);
      if (got.r === null) return 'no label read';
      return got.r >= 4.5 ? 'at least 4.5:1' : `${got.what} ${got.r}:1 over ${got.water}`;
    };
    await open();
    is(`${size}: every boat name and flag reads at 4.5:1 or more over the brightest water drawn`, 'at least 4.5:1', await legible());

    // ── still frames: under reduced motion and hidden the sea draws none ──────────────────────
    // Two pictures of the sea a moment apart: idle they differ (the water, the boats), and under
    // reduced motion or with the page hidden they are the same picture. Asked of the pixels, not of
    // the animations' list, so a moving thing that is no CSS animation is caught too.
    // A STILL PICTURE THAT IS NOT ONE SAYS WHERE IT CHANGED, and what is drawn there. "frames drawn"
    // alone came back twice from one runner and never from a desk that ran the same rows, with no
    // picture kept by either: nothing to tell a light that blinked from a boat that came in late,
    // or a camera that moved. So the two frames are compared in the page, and the row names the
    // box the change fills, how many pixels, and the elements at its centre.
    const changed = (a0, a1, r) => b.evaluate(async (p0, p1, rr) => {
      const img = async (d) => { const i = new Image(); i.src = `data:image/png;base64,${d}`; await i.decode(); return i; };
      const [i0, i1] = [await img(p0), await img(p1)];
      const w = i0.width, h = i0.height, k = w / rr.width;
      const px = (i) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, w, h).data; };
      const d0 = px(i0), d1 = px(i1);
      let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (d0[o] !== d1[o] || d0[o + 1] !== d1[o + 1] || d0[o + 2] !== d1[o + 2]) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      }
      if (!n) return ' (the same pixels in different bytes)';
      const L = Math.round(rr.x + x0 / k), T = Math.round(rr.y + y0 / k), W = Math.round((x1 - x0 + 1) / k), H = Math.round((y1 - y0 + 1) / k);
      const at = document.elementsFromPoint(L + W / 2, T + H / 2).slice(0, 4).map((e) => {
        const a = e.closest('[data-project]');
        return `${e.tagName.toLowerCase()}${[...e.classList].map(c => `.${c}`).join('')}${a ? `[${a.dataset.project}${a.dataset.session ? `/${a.dataset.session}` : ''}]` : ''}`;
      });
      return `: ${n} px in ${W}x${H} at ${L},${T}, under ${at.join(' < ') || 'nothing'}`;
    }, a0, a1, r).catch(e => ` (the change could not be read: ${String(e && e.message || e).slice(0, 80)})`);
    const frames = async (ms = 2000, say = false) => {
      const r = await b.evaluate(() => { const q = document.querySelector('.sea-stage').getBoundingClientRect(); return { x: q.left, y: q.top + 60, width: q.width, height: q.height - 60 }; });
      const shot = async () => (await b.call('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } })).data;
      const a0 = await shot(); await sleep(ms); const a1 = await shot();
      return a0 === a1 ? 'one still frame' : `frames drawn${say ? await changed(a0, a1, r) : ''}`;
    };
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await open();
    await sleep(300);
    is(`${size}: idle, the water draws frames`, 'frames drawn', await frames());
    await b.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      return null;
    });
    await sleep(200);
    is(`${size}: ...hidden, it draws none`, 'one still frame', await frames(2000, true));
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open();
    // THE FIRST FRAME IS ALREADY THE PICTURE: every boat's name is given its room at the camera's
    // scale before the sea is shown. A sea fitted below NAME_S kept the room of scale 1 until a
    // poll's render wrote the real one ~3 s after the load, and the still sea changed then with
    // nobody touching it: 34 pixels on the phone, which the two frames below catch only when a
    // slow runner puts that poll between them. Read before any poll, so it does not race one.
    is(`${size}: the first frame gives every name its room at the camera's scale`, 'every name at the camera scale', await b.evaluate(() => {
      // A number, not a string: the transform reads back rounded to six places, --s as written.
      const s = Number((document.querySelector('.sea-world').style.transform.match(/scale\(([^)]+)\)/) || [])[1]);
      const off = [...document.querySelectorAll('.sea-world .fboat-name')].filter((e) => !(Math.abs(Number(e.style.getPropertyValue('--s')) - s) < 1e-4))
        .map((e) => { const a = e.closest('[data-project]'); return `${a?.dataset.project}/${a?.dataset.session} at ${e.style.getPropertyValue('--s') || 'none'}`; });
      return off.length ? `${off.length} not at ${s}: ${off.slice(0, 3).join(', ')}` : 'every name at the camera scale';
    }));
    await sleep(300);
    is(`${size}: ...and under reduced motion the water is one still picture`, 'one still frame', await frames(2000, true));
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    // ── the camera's hand: a wheel zooms, a drag pans ────────────────────────────────────────
    // The camera from the world's one transform, and a point of open water (the stage itself under
    // it: no flag, no boat, no fleet's water) to put the pointer on.
    const camera = () => b.evaluate(() => {
      const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/.exec(document.querySelector('.sea-world').style.transform) || [];
      const r = document.querySelector('.sea-stage').getBoundingClientRect();
      return { x: +m[1], y: +m[2], s: +m[3], left: r.left, top: r.top };
    });
    const water = () => b.evaluate(() => {
      const st = document.querySelector('.sea-stage'), r = st.getBoundingClientRect();
      for (let fy = 0.55; fy < 0.95; fy += 0.04) for (let fx = 0.3; fx < 0.9; fx += 0.04) {
        const x = Math.round(r.left + r.width * fx), y = Math.round(r.top + r.height * fy);
        if (document.elementFromPoint(x, y) === st) return { x, y };
      }
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.8) };
    });
    const worldAt = (c, p) => ({ x: (p.x - c.left - c.x) / c.s, y: (p.y - c.top - c.y) / c.s });
    const wheel = async (p, dy, n = 1, mods = 0) => {
      for (let i = 0; i < n; i++) { await b.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: dy, modifiers: mods }); await sleep(20); }
      await sleep(350); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000);
    };
    const settle = async () => { await sleep(250); await until(() => !document.querySelector('.sea-map[data-moving]'), 3000); await sleep(150); };
    await open();
    const sea0 = await camera();
    const pt = await water();
    // What became of the wheel's own default, read by a listener the page did not write; and every
    // scroll offset there is, which a wheel the sea let through would have moved.
    await b.evaluate(() => {
      window.__wheels = [];
      addEventListener('wheel', (e) => window.__wheels.push(e.defaultPrevented), { passive: true });
      window.__scrolled = () => [...document.querySelectorAll('*')].reduce((a, n) => a + n.scrollTop + n.scrollLeft, scrollX + scrollY);
      return null;
    });
    const scroll0 = await b.evaluate(() => window.__scrolled());
    await wheel(pt, -200);
    let ca = await camera();
    const w0 = worldAt(sea0, pt), w1 = worldAt(ca, pt);
    is(`${size}: a wheel over the sea zooms it in, around the pointer`, 'in, around the pointer',
       `${ca.s > sea0.s * 1.2 ? 'in' : `scale ${sea0.s.toFixed(3)} to ${ca.s.toFixed(3)}`}, ${Math.hypot(w1.x - w0.x, w1.y - w0.y) < 1 ? 'around the pointer' : `the point under it moved ${Math.round(Math.hypot(w1.x - w0.x, w1.y - w0.y))} world px`}`);
    is(`${size}: ...and never scrolls the page`, 'every wheel taken, nothing scrolled',
       await b.evaluate((s0) => `${window.__wheels.length && window.__wheels.every(Boolean) ? 'every wheel taken' : `${window.__wheels.filter(x => !x).length} of ${window.__wheels.length} wheels let through`}, ${window.__scrolled() === s0 ? 'nothing scrolled' : 'scrolled'}`, scroll0));
    await wheel(pt, 200);
    is(`${size}: ...the other way, out again`, sea0.s.toFixed(3), (await camera()).s.toFixed(3));
    // A drag pans, at the zoom it was.
    ca = await camera();
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) { await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x + 15 * i, y: pt.y - 8 * i, button: 'left', buttons: 1 }); await sleep(16); }
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x + 90, y: pt.y - 48, button: 'left', clickCount: 1 });
    await settle();
    let cb = await camera();
    is(`${size}: a drag pans the sea by as far as the hand went, and does not zoom it`, 'panned 90,-48 at the same zoom',
       `panned ${Math.round(cb.x - ca.x)},${Math.round(cb.y - ca.y)} ${cb.s === ca.s ? 'at the same zoom' : `zoomed ${ca.s} to ${cb.s}`}`);
    // A trackpad's pinch is a wheel with ctrl, as browsers send it.
    ca = await camera();
    await wheel(pt, -30, 1, 2);
    cb = await camera();
    // (A phone's Chrome turns it into its own pinch and sends the page a smaller step: 1.16 for the
    // desk's 1.35, so the row asks for "in", not for how far.)
    is(`${size}: a trackpad's pinch zooms in`, 'in', cb.s > ca.s * 1.08 ? 'in' : `scale ${ca.s.toFixed(3)} to ${cb.s.toFixed(3)}`);
    if (size === 'phone') {
      // Two fingers apart zoom in; one finger pans.
      await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      const touch = (type, pts) => b.call('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      await open();
      const t0 = await camera(), q = await water();
      await touch('touchStart', [[q.x - 30, q.y], [q.x + 30, q.y]]);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', [[q.x - 30 - 8 * i, q.y], [q.x + 30 + 8 * i, q.y]]); await sleep(16); }
      await touch('touchEnd', []);
      await settle();
      const t1 = await camera();
      is('phone: two fingers spread zoom in', 'in', t1.s > t0.s * 1.4 ? 'in' : `scale ${t0.s.toFixed(3)} to ${t1.s.toFixed(3)}`);
      await touch('touchStart', [[q.x, q.y]]);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', [[q.x - 10 * i, q.y + 6 * i]]); await sleep(16); }
      await touch('touchEnd', []);
      await settle();
      const t2 = await camera();
      is('phone: ...and one finger pans, at the zoom it was', 'panned -60,36 at the same zoom',
         `panned ${Math.round(t2.x - t1.x)},${Math.round(t2.y - t1.y)} ${t2.s === t1.s ? 'at the same zoom' : `zoomed ${t1.s} to ${t2.s}`}`);
      await b.call('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
    // The keys: + and - zoom around the middle, 0 is the whole sea.
    await open();
    await b.evaluate(() => { document.activeElement?.blur(); return null; });
    const k0 = await camera();
    await key('+'); await settle();
    const k1 = await camera();
    await key('-'); await settle();
    const k2 = await camera();
    await key('+'); await settle(); await key('+'); await settle();
    await key('0'); await settle();
    const k3 = await camera();
    is(`${size}: + zooms in, - back out, and 0 is the whole sea again`, '1.50 1.00 whole far',
       `${(k1.s / k0.s).toFixed(2)} ${(k2.s / k0.s).toFixed(2)} ${k3.s.toFixed(4) === sea0.s.toFixed(4) ? 'whole' : `scale ${k3.s}`} ${(await state()).near ? 'near' : 'far'}`);
    // THE LIMITS: out, no farther than the whole sea; in, no nearer than 2.6 (sea.jsx FLEET_MAX,
    // one small fleet filling the window). That was read off a tap on scratch, a fleet with no
    // sessions, whose close-up the fit capped at exactly that. Every fleet now has its lead, and a
    // lead's ship and name are wider than a fleet with nothing in it: a desk still fits scratch's
    // lone lead at the cap, a phone a little farther out (2.44). So the cap is asked for by its
    // number, and the tap only for not going past it.
    await wheel(pt, 300, 20);
    const lo = (await camera()).s;
    await wheel(pt, -300, 30);
    const hi = (await camera()).s;
    await open();
    await flag('scratch');
    await settle();
    const tapped = (await camera()).s;
    is(`${size}: zoomed all the way out the sea is whole, and all the way in it stops at one small fleet filling the window`, `${sea0.s.toFixed(3)} to 2.600`, `${lo.toFixed(3)} to ${hi.toFixed(3)}`);
    is(`${size}: ...which a tap on the smallest fleet never flies past`, 'within', tapped <= hi + 1e-6 ? 'within' : `tapped ${tapped.toFixed(3)} past ${hi.toFixed(3)}`);

    // ── a fleet is its name ────────────────────────────────────────────────────────────────
    // A row with no name (empty, blank, a paired machine's address with nothing before its @) is
    // no fleet, and a flag the declutter crowds out on a phone's whole sea is not drawn either:
    // it was drawn as its light and its count, and a sea of many projects said "● 0" and nothing
    // more, again and again.
    const flagsSay = () => b.evaluate(() => {
      const fl = [...document.querySelectorAll('.sea-world .sea-flag')];
      const drawn = fl.filter((f) => { const cs = getComputedStyle(f); return cs.visibility !== 'hidden' && +cs.opacity > 0.05 && f.getClientRects().length; });
      const nameless = drawn.filter((f) => { const n = f.querySelector('.fleet-name'); return !n || !n.innerText.trim() || n.getBoundingClientRect().width < 8; });
      return { crowded: fl.filter(f => f.classList.contains('crowd')).length, nameless: nameless.map(f => `${f.dataset.project || '(no name)'}: "${f.innerText.replace(/\s+/g, ' ').trim()}"`) };
    });
    await open('blank');
    is(`${size}: a row with no name is no fleet: the sea draws the named ones`, sorted(fixtureNames),
       sorted(await b.evaluate(() => [...document.querySelectorAll('.sea-world .sea-fleet')].map(n => n.dataset.project))));
    await open('lots');
    const lots = await flagsSay();
    is(`${size}: with 27 projects, no flag is drawn without its name`, [], lots.nameless);
    if (size === 'phone') is('phone: ...where the whole sea does crowd them (the row above asks of something)', true, lots.crowded > 0);

    // ── a dense fleet stays legible ─────────────────────────────────────────────────────────
    // acme-api with 36 sessions and its lead, many with long names. Every boat's box (the ship, its
    // foam and its wake), its name while names are drawn, and its z with the whole of its rise
    // (6 px on and 8 px up, in the world) are measured on screen, and no two boats' may touch.
    const crowding = () => b.evaluate(() => {
      const m = document.querySelector('.sea-map');
      const sc = +(/scale\(([-\d.e]+)\)/.exec(document.querySelector('.sea-world').style.transform) || [0, 1])[1];
      const box = (r) => [r.left, r.top, r.right, r.bottom];
      const all = [];
      let names = 0, cut = 0;
      for (const a of document.querySelectorAll('.sea-world a.fboat[data-project="acme-api"]')) {
        const id = a.dataset.session;
        const b0 = box(a.querySelector('.fship').getBoundingClientRect());
        for (const n of a.querySelectorAll('.fship-wake, .fship-sea')) { const r = n.getBoundingClientRect(); b0[0] = Math.min(b0[0], r.left); b0[1] = Math.min(b0[1], r.top); b0[2] = Math.max(b0[2], r.right); b0[3] = Math.max(b0[3], r.bottom); }
        all.push({ id, what: 'boat', r: b0 });
        const nm = a.querySelector('.fboat-name');
        if (nm && +getComputedStyle(nm).opacity > 0) { names++; if (nm.scrollWidth > nm.clientWidth + 1) cut++; all.push({ id, what: 'name', r: box(nm.getBoundingClientRect()) }); }
        const z = a.querySelector('.fship-z');
        if (z) {
          const was = z.style.animation; z.style.animation = 'none';
          const r = box(z.getBoundingClientRect()); z.style.animation = was;
          all.push({ id, what: 'z', r: [r[0], r[1] - 8 * sc, r[2] + 6 * sc, r[3]] });
        }
      }
      const hits = [];
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const p = all[i], q = all[j];
        if (p.id !== q.id && p.r[0] < q.r[2] && q.r[0] < p.r[2] && p.r[1] < q.r[3] && q.r[1] < p.r[3]) hits.push(`${p.id} ${p.what} on ${q.id} ${q.what}`);
      }
      const st = document.querySelector('.sea-stage').getBoundingClientRect();
      const out = all.filter(x => x.what === 'boat' && (x.r[0] < st.left || x.r[2] > st.right || x.r[1] < st.top || x.r[3] > st.bottom)).length;
      return { boats: all.filter(x => x.what === 'boat').length, names, cut, touch: hits.length ? `${hits.length} touch: ${hits.slice(0, 2).join(', ')}` : 'none touch', out, near: m.classList.contains('near') };
    });
    await open('dense');
    is(`${size}: no fleet lies across another, a fleet of 37 among them`, 'none overlap', await b.evaluate(() => {
      const h = [...document.querySelectorAll('.sea-world .sea-hull')].map(n => ({ p: n.closest('.sea-fleet').dataset.project, r: n.getBoundingClientRect() }));
      const o = [];
      for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) { const a = h[i].r, z = h[j].r; if (a.left < z.right && z.left < a.right && a.top < z.bottom && z.top < a.bottom) o.push(`${h[i].p} on ${h[j].p}`); }
      return o.length ? o.join(', ') : 'none overlap';
    }));
    await flag('acme-api');
    await settle();
    let d = await crowding();
    is(`${size}: a fleet of 37 close up: all of it in view, close up, and no boat, name or z touches another's`, '37 boats, 0 out of view, near, none touch',
       `${d.boats} boats, ${d.out} out of view, ${d.near ? 'near' : 'far'}, ${d.touch}`);
    if (size === 'desk') is('desk: ...every boat says its name there, the long ones ending in an ellipsis inside their cell', '37 names, some cut', `${d.names} names, ${d.cut ? 'some cut' : 'none cut'}`);
    await b.evaluate(() => { document.activeElement?.blur(); return null; });
    await key('+'); await settle(); await key('+'); await settle();
    d = await crowding();
    is(`${size}: ...zoomed in, still none touch, and the names are drawn`, 'none touch, names drawn', `${d.touch}, ${d.names ? 'names drawn' : 'no names'}`);
    // Every name is drawn from one scale up and no flag is crowded a step closer, so each of them came
    // in one frame. What is asked is the change on the way: a name let go of and a flag crowded out are
    // still there in the next style, with the fade that takes them.
    is(`${size}: ...and a name, and a crowded flag, come and go with a fade`, 'name fades, flag fades', await b.evaluate(() => {
      const m = document.querySelector('.sea-map'), n = document.querySelector('.sea-world a.fboat[data-project="acme-api"]:not(:focus-visible):not(:hover) .fboat-name'), f = [...document.querySelectorAll('.sea-world .sea-flag:not(.crowd)')].find(x => !x.matches(':focus-visible'));
      const fades = (el, off, on) => { if (!el || +getComputedStyle(el).opacity < 1) return 'was not drawn'; off(); const now = +getComputedStyle(el).opacity, going = el.getAnimations().some(x => x.transitionProperty === 'opacity'); on(); return now > 0 && going ? 'fades' : 'gone at once'; };
      return `name ${fades(n, () => m.removeAttribute('data-names'), () => m.setAttribute('data-names', ''))}, flag ${fades(f, () => f.classList.add('crowd'), () => f.classList.remove('crowd'))}`;
    }));
    await settle();
    await key('-'); await settle(); await key('-'); await settle(); await key('-'); await settle();
    d = await crowding();
    is(`${size}: ...zoomed out, none touch either`, 'none touch', d.touch);
    // The whole of a long name, on the boat the focus is on.
    await key('0'); await settle();
    await b.evaluate(() => { document.querySelector('a.fboat[data-session="billing-svc-invoice-retry-backoff"]')?.focus(); return null; });
    await settle();
    is(`${size}: ...and a long name says itself whole on the boat in focus`, 'whole', await b.evaluate(() => {
      const n = document.querySelector('a.fboat[data-session="billing-svc-invoice-retry-backoff"] .fboat-name');
      return !n ? 'no name' : +getComputedStyle(n).opacity === 0 ? 'hidden' : n.scrollWidth > n.clientWidth + 1 ? 'cut' : 'whole';
    }));

    // ── what Jarvis waits on a yes for, raised on the first page ────────────────────────────
    // A raised thing opens as a sheet, by itself, wherever it is raised; the first page is where
    // the owner answers Jarvis, so a proposal that waits opens there without a tap, the sheet the
    // assistant's panel draws too (assistant.jsx Proposals). OVER THE WHOLE SCREEN: drawn inside
    // the sea, a sheet would be boxed by it (its paint containment makes it the box a fixed
    // element is placed in) and stacked under the bar, so the scrim's size is asked, not its being.
    const asks = () => b.evaluate(() => {
      const slot = document.querySelector('.sea-page > .proposal-slot');
      const d = slot?.querySelector('[role=dialog]'), sc = d?.closest('.scrim'), back = slot?.querySelector('.proposal-return');
      const r = sc?.getBoundingClientRect();
      return { sheet: d ? (d.textContent.match(/K7Q2/) || ['no id'])[0] : 'no sheet',
               screen: r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : '',
               back: !!back && back.getClientRects().length > 0 };
    });
    const screen = await b.evaluate(() => `0,0 ${innerWidth}x${innerHeight}`);
    await open('asks');
    await until(() => !!document.querySelector('.sea-page > .proposal-slot [role=dialog]'), 8000);
    const slotW = () => b.evaluate(() => { const n = document.querySelector('.sea-page > .proposal-slot'); return n ? Math.round(n.getBoundingClientRect().width) : 'no slot'; });
    const slotWs = [await slotW()];
    let a = await asks();
    is(`${size}: a proposal waiting on a yes opens its sheet on the first page, by itself`, 'K7Q2', a.sheet);
    is(`${size}: ...over the whole screen, as a sheet is everywhere`, screen, a.screen);
    await b.evaluate(() => { document.querySelector('.sea-page > .proposal-slot .modal .x')?.click(); return null; });
    await until(() => !document.querySelector('.sea-page > .proposal-slot [role=dialog]'), 3000);
    a = await asks();
    is(`${size}: ...its close puts it away, and the way back to it stays on the page`, 'no sheet true', `${a.sheet} ${a.back}`);
    slotWs.push(await slotW());
    // ON A PHONE THE BUTTON IS SHORT, how many wait and a word, in the yellow of needing the owner;
    // its name is the whole of it, which a reader hears. A desk has the room for the words.
    is(`${size}: ...on a phone short, how many and a word, in the yellow; named in full`,
       size === 'phone' ? '1 · Answer | Answer the request | 120 or less | yellow' : 'Answer the request | Answer the request',
       await b.evaluate((phone) => {
         const n = document.querySelector('.sea-page > .proposal-slot .proposal-return');
         if (!n) return 'no button';
         const probe = document.createElement('i'); probe.style.color = 'var(--yellow)'; document.body.append(probe);
         const yellow = getComputedStyle(probe).color; probe.remove();
         const w = n.getBoundingClientRect().width, said = n.innerText.replace(/\s+/g, ' ').trim();
         const name = n.getAttribute('aria-label') || n.textContent.replace(/\s+/g, ' ').trim();
         return phone ? `${said} | ${name} | ${w <= 120 ? '120 or less' : `${Math.round(w)} px`} | ${getComputedStyle(n).color === yellow ? 'yellow' : getComputedStyle(n).color}` : `${said} | ${name}`;
       }, size === 'phone'));
    is(`${size}: ...and no count's words are cut by it: each ends before it, or runs on under the row's fade`, 'none cut', await cuts());
    is(`${size}: ...a button that covers none of the search or its counts`, 'clear', await b.evaluate(() => {
      const r = document.querySelector('.sea-page > .proposal-slot .proposal-return')?.getBoundingClientRect();
      if (!r) return 'no button';
      // What shows of each: a count past the end of its row is scrolled out of it, not under the
      // button, so a count is measured as far as its row shows it.
      const row = document.querySelector('.sea-chips')?.getBoundingClientRect();
      const hit = [...document.querySelectorAll('.sea-find, .sea-chips .lg')].find(n => {
        const q = n.getBoundingClientRect(), right = n.matches('.lg') && row ? Math.min(q.right, row.right) : q.right;
        return right > r.left && q.left < r.right && q.bottom > r.top && q.top < r.bottom;
      });
      return hit ? `covers ${hit.className}` : 'clear';
    }));
    await b.evaluate(() => { document.querySelector('.sea-page > .proposal-slot .proposal-return')?.click(); return null; });
    is(`${size}: ...and opens it again`, 'K7Q2', (await until(() => !!document.querySelector('.sea-page > .proposal-slot [role=dialog]'), 3000)) && (await asks()).sheet);
    await b.evaluate(() => { document.querySelector('.sea-page > .proposal-slot .modal .x')?.click(); return null; });
    await until(() => !document.querySelector('.sea-page > .proposal-slot [role=dialog]'), 3000);
    await b.evaluate(() => { document.querySelector('.side .as-entry')?.click(); return null; });
    is(`${size}: ...and the assistant's panel lists it too`, true, !!(await until(() => !!document.querySelector('.assistant .proposal-return'), 5000)));
    await b.evaluate(() => { document.querySelector('.assistant .as-head .x')?.click(); return null; });
    await open();
    await sleep(800);
    a = await asks();
    is(`${size}: with nothing waiting, the first page has no sheet and no button`, 'no sheet false', `${a.sheet} ${a.back}`);
    // THE SLOT KEEPS ITS WIDTH, the button in it or not, so nothing beside it moves when one comes
    // or goes: with the sheet open, with the button, and with nothing waiting.
    slotWs.push(await slotW());
    is(`${size}: ...and the slot keeps its width, the sheet open, the button there, or nothing waiting`, `${slotWs[1]} ${slotWs[1]} ${slotWs[1]}`, slotWs.join(' '));

    // ── every fleet has its lead, drawn asleep when it is not running ─────────────────────────
    // A lead that was closed, or never opened on that machine, is in no list, and the sea drew a
    // fleet with no session as a bare flag saying 0 over empty water. Now it draws that fleet's
    // lead as a hibernated lead is drawn (sea.jsx fleetsOf), counts it as one asleep session, and a
    // tap starts it with the project page's own start (wake.jsx start, fleet.lead) and opens it.
    // 'nolead' hibernates acme-api's lead, the one a drawn lead must not be told apart from.
    const verbs = () => b.evaluate(async () => ((await (await import('./api.js')).getAudit()).rows || []).map(r => `${r.verb} ${r.project}`));
    const boatSig = (p) => b.evaluate((x) => {
      const a = document.querySelector(`.sea-world a.fboat[data-project="${x}"][data-session="master"]`);
      if (!a) return 'no lead boat';
      return `${[...a.classList].sort().join(' ')} | ${a.querySelector('.fship')?.outerHTML || 'no ship'} | ${a.querySelector('.fboat-name')?.textContent || ''} | ${a.querySelector('.fship-z') ? 'z' : 'no z'}`;
    }, p);
    await open('nolead');
    is(`${size}: the hibernated lead a drawn one is held up against is drawn asleep, with its z`, 'z', (await boatSig('acme-api')).split(' | ').pop());
    is(`${size}: a fleet with no session has one boat, its lead, big at the head of it`, 'master big',
       await b.evaluate(() => [...document.querySelectorAll('.sea-world a.fboat[data-project="scratch"]')].map(a => `${a.dataset.session}${a.classList.contains('big') ? ' big' : ''}`).join(', ')));
    is(`${size}: ...drawn exactly as a hibernated lead: the same ship, the same z, the same name`, await boatSig('acme-api'), await boatSig('scratch'));
    is(`${size}: ...its flag says 1, and a reader hears one session`, '1 | scratch, 1 session',
       await b.evaluate(() => { const f = document.querySelector('.sea-flag[data-project="scratch"]'); return `${f?.querySelector('.flag-n')?.textContent.trim()} | ${f?.getAttribute('aria-label')}`; }));
    // toolbox has workers and no lead: its lead is drawn where a lead stands, in front of them.
    is(`${size}: a fleet with workers and no lead has its lead drawn in front of them`, 'master, in front',
       await b.evaluate(() => {
         const bs = [...document.querySelectorAll('.sea-world a.fboat[data-project="toolbox"]')], big = bs.filter(a => a.classList.contains('big'));
         if (big.length !== 1) return `${big.length} big boats`;
         const r = big[0].getBoundingClientRect();
         return `${big[0].dataset.session}, ${bs.every(a => a === big[0] || a.getBoundingClientRect().right <= r.left + 1) ? 'in front' : 'among them'}`;
       }));
    // Asked of the data, not of the boats: a count that only matched the boats drawn would pass
    // with the leads left out of both.
    const offWant = await b.evaluate(async (nl) => {
      const api = await import('./api.js');
      let n = nl;
      for (const p of (await api.getProjects()).projects) for (const c of (await api.getGrid(p.name)).cards || [])
        if (c.lost || c.asleep || !['need-you', 'working', 'starting', 'ready', 'limit', 'interrupted', 'unknown', 'idle'].includes(c.status)) n++;
      return n;
    }, noLead.length);
    is(`${size}: the asleep count counts each drawn lead`, offWant,
       await b.evaluate(() => Number((/^\d+/.exec(document.querySelector('.sea-chips button.lk-off')?.getAttribute('aria-label') || '') || [0])[0])));
    is(`${size}: ...and drawing them starts nothing`, [], await verbs());
    is(`${size}: ...the whole sea frames every flag and boat, the drawn leads with them`, 'boats big enough, all on screen', await wholeSea());
    is(`${size}: ...every flag whole, 15 px or more inside the stage`, [], await framed());
    await type('master');
    is(`${size}: the search finds every fleet's lead, the drawn ones too`, sorted(want.projects).map(p => `lead ${p}`),
       sorted(await b.evaluate(() => [...document.querySelectorAll('.sea-found .sea-hit')].map(n => `${n.querySelector('.grow')?.textContent.trim()} ${n.querySelector('small')?.textContent.trim()}`))));
    // The tap: in close, as a person would, then on the drawn lead. It starts, in the starting look
    // a woken session has; the start asked is the lead's, for that project; and then it opens.
    await open('nolead');
    await flag('scratch');
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    const tapLead = (p) => b.evaluate(async (x) => {
      document.querySelector(`.sea-world a.fboat[data-project="${x}"][data-session="master"]`)?.click();
      await new Promise(r => setTimeout(r, 150));
      const a = document.querySelector(`.sea-world a.fboat[data-project="${x}"][data-session="master"]`);
      return a ? ([...a.classList].find(k => k.startsWith('lk-')) || 'no look') : 'gone';
    }, p);
    is(`${size}: a tap on a drawn lead starts it, in the look a session starting has`, 'lk-work', await tapLead('scratch'));
    is(`${size}: ...then opens it`, '#/p/scratch/s/master', await until(() => location.hash === '#/p/scratch/s/master' && location.hash, 8000));
    is(`${size}: ...having asked the project page's start for that project, and no wake`, ['fleet_lead_start scratch'], await verbs());
    // On a paired machine the same: the start is by the project's name, which the other machine
    // looks up (web/src/lead.js), and the session opened is that machine's.
    await open('paired');
    is(`${size}: a paired machine's fleet with no session has its lead drawn too`, 'master big',
       await b.evaluate(() => [...document.querySelectorAll('.sea-world a.fboat[data-project="billing-svc@vm"]')].map(a => `${a.dataset.session}${a.classList.contains('big') ? ' big' : ''}`).join(', ') || 'no boat'));
    await flag('billing-svc@vm');
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    await tapLead('billing-svc@vm');
    is(`${size}: ...and a tap starts it there, by name, and opens it`, `#/p/billing-svc%40vm/s/master fleet_lead_start billing-svc@vm`,
       `${await until(() => /\/s\//.test(location.hash) && location.hash, 8000)} ${(await verbs()).join(', ')}`);
    // A start that fails says why in the wake's own sheet, over the whole screen, and its "Try
    // again" starts the lead again. A retry that woke instead would wake a session that is not
    // there: the fixture's wake says yes to anything, so that retry would open the session.
    await open('leadfail');
    await flag('scratch');
    await until(() => !document.querySelector('.sea-map[data-moving]') && document.querySelector('.sea-map.near'), 3000);
    await tapLead('scratch');
    const sheetAt = () => until(() => {
      const d = [...document.querySelectorAll('[role=dialog]')].find(n => /master/.test(n.textContent) && /grid-empty/.test(n.textContent));
      const r = d?.closest('.scrim')?.getBoundingClientRect();
      return r && `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    }, 6000);
    is(`${size}: a drawn lead whose start fails says why in a sheet over the whole screen`, screen, await sheetAt());
    await b.evaluate(() => { [...document.querySelectorAll('[role=dialog] button')].find(n => /try again/i.test(n.textContent))?.click(); return null; });
    await sleep(300);
    is(`${size}: ...and its "Try again" starts it again, not a wake`, `${screen} #/ none`,
       `${await sheetAt()} ${await b.evaluate(() => location.hash)} ${(await verbs()).join(', ') || 'none'}`);

    // ── a wake that fails says why, over the whole screen too ─────────────────────────────────
    // A sleeping boat wakes before it opens (wake.jsx), and one whose wake fails says why in a
    // sheet: csv-export's, whose folder went with its merge in the asleep fixture. The sea draws
    // that sheet, and drawn inside its box it was boxed as the proposals' would be (above).
    await open('asleep');
    await b.evaluate(() => { [...document.querySelectorAll('.fboat')].find(n => /^csv-export,/.test(n.getAttribute('aria-label') || ''))?.click(); return null; });
    is(`${size}: a sleeping boat whose wake fails says why in a sheet over the whole screen`, screen, await until(() => {
      const d = [...document.querySelectorAll('[role=dialog]')].find(n => /csv-export/.test(n.textContent));
      const r = d?.closest('.scrim')?.getBoundingClientRect();
      return r && `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    }, 6000));

    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  if (srv) srv.close();
}
done(0);
