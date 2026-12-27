#!/usr/bin/env node
// status-page-check — the Status page (web/ui/status.jsx), drawn by a real browser at a phone's size and
// at a desk's.
//
//     node test/helpers/status-page-check.mjs [<shots dir>]     # "name <US> want <US> got" rows
//
// What the rows MEAN is status-check.mjs's, asked with no browser. This asks what a person is shown: the
// order drawn, that a number nobody measured is words and never a 0, that a count cut at a limit says so,
// which machine is missing, and where a tap goes. The demo's own backend answers, with the files it reads
// swapped for the variant in the query string (window.fetch, before the app runs), so the order and the
// totals on the screen come from the rule the server uses.
//   ONE BROWSER, resized: phone, a narrow phone, a desk.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), US = '\x1f';
const shots = process.argv[2] || '', rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got === undefined ? null : got));
let b = null, srv = null;
const done = async (code) => { console.log(rows.join('\n')); try { await b?.close(); } catch {} try { srv?.close?.(); } catch {} process.exit(code); };
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); done(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); done(1); });

const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'fixtures', f), 'utf8'));
const H = 3600, D = 86400;
const pr = (n, title, h) => ({ n, title, at_ago: h * H });
const prs = (o = {}) => ({ at_ago: 130, merged: 0, more: false, weeks: [0, 0, 0, 0, 0, 0, 0, 0], median: null, last: null, main: { name: 'main', ci: 'green', at_ago: 2 * D }, ...o,
  open: { total: 0, more: false, red: 0, running: 0, green: 0, none: 0, first: null, first_red: null, ...(o.open || {}) } });
const quietSes = { total: 1, working: [], need: [], last: 0 }, asks = (fresh, older, text, ago) => ({ read: true, fresh, older, newest: text ? { text, since_ago: ago } : null });
// Ten projects, one or two of each state, written here in no order at all.
const P = {
  'acme-docs': { github: 'ok', repo: 'acme/docs', sessions: { ...quietSes, last_ago: 5 * D }, waiting: asks(0, 0), prs: prs({ merged: 4, weeks: [0, 0, 1, 0, 0, 2, 1, 0], median: 2400, last_ago: 9 * D, main: { name: 'main', ci: 'green', at_ago: 9 * D } }), deploy: { at_ago: 9 * D, ok: true, from: 'github' } },
  'scratch': { github: 'none', sessions: { ...quietSes, total: 0 }, waiting: { read: false, fresh: 0, older: 0, newest: null } },
  'acme-mobile': { github: 'ok', repo: 'acme/mobile', sessions: quietSes, waiting: asks(0, 0), prs: prs({ merged: 2, weeks: [1, 0, 1, 0, 0, 0, 0, 0], median: 12000, last_ago: 40 * D, open: { total: 1, green: 1, first: pr(7, 'Cart: swipe to remove', 52 * 24) } }) },
  'billing-svc': { github: 'ok', repo: 'acme/billing-svc', sessions: { total: 3, working: ['webhooks', 'invoices'], need: [] , last: 0 }, waiting: asks(0, 0), prs: prs({ merged: 300, more: true, weeks: [0, 0, 0, 0, 0, 90, 140, 70], median: 420, last_ago: 900, open: { total: 2, running: 1, green: 1, first: pr(311, 'Invoice numbers per country', 1) } }), deploy: { at_ago: 1900, ok: true, from: 'memory' } },
  'acme-web': { github: 'ok', repo: 'acme/web', sessions: { total: 2, working: ['cache'], need: [], last: 0 }, waiting: asks(0, 0), prs: prs({ merged: 38, weeks: [0, 2, 5, 8, 6, 9, 5, 3], median: 13200, last_ago: 9 * H, open: { total: 3, red: 1, green: 2, first: pr(90, 'Prices', 2), first_red: pr(88, 'Show the price the cache agreed on', 5) } }), deploy: { at_ago: 26 * H, ok: false, from: 'github' } },
  'acme-api': { github: 'ok', repo: 'acme/api', sessions: { total: 7, working: ['list-pages'], need: ['api-fix'], last: 0 }, waiting: asks(1, 0, 'Turn off the old v1 API routes this Friday, or wait a month?', 600), prs: prs({ merged: 61, weeks: [4, 6, 9, 3, 11, 12, 9, 7], median: 5400, last_ago: 2 * H, open: { total: 1, green: 1, first: pr(214, 'Page the audit list', 3) } }), deploy: { at_ago: 3 * H, ok: true, from: 'memory' } },
  'toolbox': { github: 'ok', repo: 'acme/toolbox', sessions: quietSes, waiting: asks(2, 5, 'Merge the KPI report once you have looked at it?', 2 * H), prs: prs({ merged: 9, weeks: [1, 0, 0, 3, 0, 2, 2, 1], median: 1500, last_ago: 2 * D }) },
  'acme-notes': { github: 'none', sessions: quietSes, waiting: asks(0, 16, 'Which folder should the notes go in?', 14 * D) },
  'acme-infra': { github: 'access', repo: 'acme/infra', sessions: null, waiting: { read: null, fresh: 0, older: 0, newest: null } },
  'acme-old': { github: 'ok', repo: 'acme/old', sessions: quietSes, waiting: asks(0, 0), prs: prs({ main: { name: 'main', ci: 'none', at_ago: 90 * D } }) },
};
const list = { ...read('projects.json'), projects: Object.keys(P).map(name => ({ name, profile: name === 'acme-notes' || name === 'scratch' ? 'personal' : 'work', path: `~/${name}`, agent: null, sched: null })) };
const READ = { sessions_ago: 6, waiting_ago: 0, deploys_ago: 0, github: { at_ago: 190, repos: 8, why: ['access'] } };
const all = { read: READ, self: P };
const PEER = { 'acme-api': { ...P['acme-docs'], repo: 'acme/api', prs: P['acme-api'].prs }, 'billing-svc': { ...P.toolbox, repo: 'acme/billing-svc', prs: P['billing-svc'].prs, sessions: quietSes, waiting: asks(1, 0, 'Rotate the staging key now, or after the deploy?', 5400) } };
const paired = { ...all, peer: PEER, peer_read: { sessions_ago: 9, waiting_ago: 1, deploys_ago: 1, github: { at_ago: 70, repos: 2, why: [] } } };
const noGh = (why) => ({ read: { ...READ, github: { at: null, repos: 8, why: [why] } }, self: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, v.github === 'none' ? v : { ...v, github: why, prs: null, deploy: v.deploy?.from === 'memory' ? v.deploy : null }])) });
const V = { all, paired, login: noGh('login'), reading: noGh('reading'), old: { ...paired, peer_status: 403 },
  // Read once, and then GitHub stopped answering: the numbers stay, with their age.
  kept: { ...all, self: { ...P, toolbox: { ...P.toolbox, github: 'slow', prs: { ...P.toolbox.prs, at_ago: 3 * H } } } },
  blind: { read: { sessions: null, waiting: null, deploys_ago: 0, github: { at: null, repos: 8, why: ['login'] } }, self: Object.fromEntries(Object.entries(noGh('login').self).map(([k, v]) => [k, { ...v, sessions: null, waiting: { read: null, fresh: 0, older: 0, newest: null } }])) } };
const usage = read('usage.json');

const INJECT = `(() => {
  const V = ${JSON.stringify(V)}, LIST = ${JSON.stringify(list)}, U = ${JSON.stringify(usage)};
  const q = new URLSearchParams(location.search), v = q.get('v'); if (!v) return;
  try { localStorage.setItem('gfw.lang', q.get('lang') || 'en'); q.get('pair') ? localStorage.setItem('gf.fixture.paired', q.get('pair')) : localStorage.removeItem('gf.fixture.paired'); } catch {}
  const real = window.fetch.bind(window), j = (x) => Promise.resolve(new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } }));
  window.__status = 0;
  window.fetch = (u, o) => { const s = String(u);
    if (s.includes('fixtures/status.json')) { window.__status++; return j(v === 'reading' && window.__status > 2 ? V.all : V[v]); }
    if (s.includes('fixtures/projects.json')) return j(LIST);
    if (s.includes('fixtures/usage.json')) return j(q.get('usage') === 'off' ? { ...U, enabled: false, profiles: [] } : U);
    if (s.includes('fixtures/jarvis.json')) return real(u, o).then(async r => new Response(JSON.stringify({ ...await r.json(), pending: [] }), { status: 200 }));
    return real(u, o); };
})();`;

try {
  srv = await serveDir(path.join(ROOT, 'web'));
  try { b = await wholeApp(launch({ width: 390, height: 844, scale: 2, mobile: true })); }
  catch (e) { if (/no chrome/i.test(String(e && e.message))) { rows.push(['#SKIP', 'the Status page, drawn', 'no chrome to draw it in'].join(US)); await done(0); } throw e; }
  const errors = [];
  b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push(String(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text).split('\n')[0]); });
  await b.call('Page.enable', {}); await b.call('Runtime.enable', {});
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  const until = async (fn, ...a) => { let v; for (let i = 0; i < 100; i++) { v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(80); } return v; };
  let nth = 0;
  const open = async (q, hash = '#/status') => {
    await b.call('Page.navigate', { url: `${srv.base}/index.html?${q}&t=${++nth}${hash}` });   // a new address: one that differs in its hash alone is not a load
    return until(() => { [...document.querySelectorAll('button')].find(x => /^(continue without it|seguir sin|continuar sin)/i.test(x.textContent.trim()))?.click();
      return !!document.querySelector('.st-page .st-strip') && !document.querySelector('.st-page .sk'); });
  };
  const page = () => b.evaluate(() => {
    const T = (e) => (e ? e.innerText.replace(/\s+/g, ' ').trim() : null), q = (s) => [...document.querySelectorAll(s)];
    return {
      order: q('.st-table tr[data-project]').map(r => r.dataset.project).join(' '),
      rows: Object.fromEntries(q('.st-table tr[data-project]').map(r => [r.dataset.project, { word: T(r.querySelector('.st-word')), why: T(r.querySelector('.st-why')),
        // The words of a cell, without the label a phone puts before them (that is CSS, so it is not in here).
        cells: [...r.querySelectorAll('td[data-k]')].map(T) }])),
      quiet: T(document.querySelector('.st-quiet')), strip: q('.st-strip > *').map(T), miss: q('.st-miss').map(T), title: T(document.querySelector('.page-head h1')), src: q('.st-src:not(.st-lims) tbody tr').map(r => [...r.children].map(T)),
      lims: q('.st-lims tbody tr').map(r => [...r.children].map(T)), nav: q('.side a[href="#/status"]').map(a => `${a.textContent.trim()}${a.classList.contains('on') ? ' on' : ''}`).join(),
      sideways: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth > 1 || q('.main').some(m => m.scrollWidth - m.clientWidth > 1),
      cut: q('.st-strip *, .st-table td, .st-table td *').filter(e => !e.closest('.st-why') && getComputedStyle(e).display !== 'inline' && e.scrollWidth > e.clientWidth + 1 && e.clientWidth).map(e => e.className + ':' + e.textContent.slice(0, 30)).join(' | '),
    };
  });
  const shot = async (name, full = true) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    const h = full ? await b.evaluate(() => Math.ceil(document.querySelector('.st-page').getBoundingClientRect().bottom + (document.querySelector('.main')?.scrollTop || 0))) : 0;
    const [w, was] = size; if (full && h > was) { await b.viewport(w, h); await sleep(250); }
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    if (full && h > was) await b.viewport(w, was);
  };
  let size = [390, 844];
  const at = async (w, h) => { size = [w, h]; await b.viewport(w, h); };

  // ── a phone ──
  const drawn = await open('v=all');
  is('the page is drawn', true, drawn);
  if (!drawn) await done(1);                        // every row below would wait out its whole time for it
  let p = await page();
  is('THE ORDER on the screen: waiting on you, red, working, an open PR, old questions, up to date', 'acme-api toolbox acme-web billing-svc acme-mobile acme-notes acme-docs acme-infra', p.order);
  is('...each with its state in words, and one only partly measured is not called up to date', 'Waiting on you, Waiting on you, Red, Working, PR open, Old questions, Up to date, Partly measured', Object.values(p.rows).map(r => r.word).join(', '));
  is('...and what to look at first', ['1 session blocked api-fix', '2 questions Merge the KPI report once you have looked at it?', 'PR #88, CI red Show the price the cache agreed on', '2 sessions working webhooks, invoices', 'PR #7 opened 52 d ago Cart: swipe to remove', '16 questions the newest is from 14 d ago'],
     Object.values(p.rows).slice(0, 6).map(r => r.why));
  is('a project with nothing in eight weeks is folded into one line', '2 quiet for 8 weeks: acme-old, scratch', p.quiet);
  is('a row has its sessions, PRs merged, how long they take, the open ones by CI, and the last deploy', ['1', '38', '4 h', '3, 1 red', '1 d ago, failed'], p.rows['acme-web'].cells);
  is('NOT MEASURED IS WORDS, never a 0: sessions, GitHub and the deploy', ['not measured', 'not measured: gh cannot see this repo', 'not measured'], p.rows['acme-infra'].cells);
  is('...and a project with no GitHub says that', 'not measured: no GitHub', p.rows['acme-notes'].cells[1]);
  is('THE CAP: a count that stopped at a limit says so', '300 or more', p.rows['billing-svc'].cells[1]);
  is('the strip: who waits, who works, and the open PRs with the red ones and what was not read', ['2 projects waiting on you', '4 sessions working in 9 of 10 projects', '7 open PRs, 1 red in 7 of 8 repos'], p.strip.slice(0, 3));
  is('...and what is left of Claude in the profile with least, with when it resets and when it was read', ['Claude 5 h 1% left personal resets … read 10 min ago', 'Claude 7 days 29% left personal resets … read 10 min ago'], p.strip.slice(3).map(x => x.replace(/resets .+ read/, 'resets … read')));
  await shot('phone-projects');
  is('a tap anywhere on a row opens that project', '#/p/toolbox', await b.evaluate(() => { document.querySelector('tr[data-project=toolbox] .c-why').click(); return location.hash; }));
  await open('v=all'); await b.evaluate(() => { document.querySelector('.menu-btn').click(); });
  is('the menu has it, by its name, lit while it is open', 'Status on', (await until(() => !!document.querySelector('.side.open')), await page()).nav);
  await open('v=all', '#/status/sources'); p = await page();
  is('where it comes from: a row per number, each with how old it is', ['What waits on you|now', 'Sessions working and blocked|now', 'PRs open and merged, and how long they take|3 min ago · gh cannot see every repo', 'CI of each open PR and of the main branch|3 min ago · gh cannot see every repo', 'Last deploy|now'], p.src.slice(0, 5).map(r => `${r[0]}|${r[2]}`));
  is('...and every profile\'s limits', usage.profiles.map(x => x.profile), p.lims.map(r => r[0]));
  await shot('phone-sources');
  await open('v=login'); p = await page();
  is('GITHUB NOT READ: the page is there, the reason on it once and in every row that has a repo', ['gh is signed out on this computer, so pull requests and CI are not being read. Run gh auth login.', 8, 'not measured open PRs'],
     [p.miss.join(' / '), Object.values(p.rows).filter(r => r.cells[1] === 'not measured: gh signed out').length, p.strip[2]]);
  is('...what waits on you is still first, and no project is called quiet for it', 'acme-api toolbox | 1 quiet for 8 weeks: scratch', `${p.order.split(' ').slice(0, 2).join(' ')} | ${p.quiet}`);
  await shot('phone-github-signed-out');
  await open('v=paired&pair=offline'); p = await page();
  is('A MACHINE THAT IS OFF is named, with when it was last seen, and this one\'s projects are there', ['vm is not answering, so its projects are not on this page. Last seen 3 h ago.', 8], [p.miss.join(' / '), p.order.split(' ').length]);
  await shot('phone-machine-missing');
  await open('v=old&pair=online'); p = await page();
  is('...one on an older ghostfleet is named as that', 'vm runs an older ghostfleet without this page, so its projects are not here. Update ghostfleet on it.', p.miss.join(' / '));
  await open('v=paired&pair=online'); p = await page();
  is('...and one that answers has its projects in the same order, under its name', 'acme-api toolbox billing-svc@vm acme-web', p.order.split(' ').slice(0, 4).join(' '));
  is('...with nothing said to be missing', '', p.miss.join(' / '));
  await open('v=reading'); 
  is('a repo still being read says so', 'reading…', (await page()).rows['acme-web'].cells[1]);
  is('...and its numbers come without a reload', '38', await until(() => { const c = document.querySelector('tr[data-project=acme-web] .c-prs .v'); return c && c.innerText.trim(); }));
  await open('v=kept'); 
  is('numbers GitHub gave before it stopped answering stay, with their age', '9 read 3 h ago', (await page()).rows.toolbox.cells[1]);
  await open('v=blind&usage=off'); p = await page();
  is('nothing measured at all: the strip has no 0 in it', ['not measured projects waiting on you', 'not measured sessions working', 'not measured open PRs', 'Claude 5 h not measured', 'Claude 7 days not measured'], p.strip);
  await open('v=all&lang=es'); p = await page();
  is('in Spanish it is Estado, in the same words as the rest of the app', ['Te espera', 'no medido', '300 o más', '2 quietos en 8 semanas: acme-old, scratch'], [p.rows['acme-api'].word, p.rows['acme-infra'].cells[0], p.rows['billing-svc'].cells[1], p.quiet]);
  is('...its title and its place in the menu too', `${es['state.title']} on`, p.nav);
  await shot('phone-projects-es');
  // ── every size: nothing is cut off and nothing scrolls sideways ──
  for (const [w, h] of [[390, 844], [320, 700], [1280, 800], [1000, 800]]) {
    await at(w, h);
    for (const q of ['v=paired&pair=online', 'v=login&lang=es', 'v=paired&pair=online&lang=es#/status/sources']) {
      const [s, tab] = q.split('#'); await open(s, tab ? `#${tab}` : undefined); p = await page();
      is(`${w} wide, ${q}: nothing is cut off, and the page does not scroll sideways`, 'false ', `${p.sideways} ${p.cut}`);
    }
  }
  // ── a desk ──
  await at(1440, 900);
  await open('v=all'); await shot('desktop-projects');
  is('at a desk the weeks are drawn, a bar each, with their numbers for a reader', '8 PRs merged per week: 4, 6, 9, 3, 11, 12, 9, 7', await b.evaluate(() => { const m = document.querySelector('tr[data-project=acme-api] .mini'); return m.checkVisibility() ? `${m.children.length} ${m.getAttribute('aria-label')}` : 'not drawn'; }));
  await open('v=all', '#/status/sources'); await shot('desktop-sources');
  await open('v=login'); await shot('desktop-github-signed-out');
  await open('v=paired&pair=offline'); await shot('desktop-machine-missing');
  await open('v=paired&pair=online&lang=es'); await shot('desktop-two-machines-es');
  is('no error on the page through all of it', '', errors.join(' | ').slice(0, 300));
  await done(0);
} catch (e) { console.error(String(e && e.stack || e)); await done(1); }
