#!/usr/bin/env node
// test/helpers/queue-ghosts-check.mjs — THE QUEUE'S CHIPS, and WHAT THE GHOSTS WAIT ON THE OWNER FOR,
// in a real browser at a phone's width and at a desk's, on the fixture backend.
//
//     node test/helpers/queue-ghosts-check.mjs               rows for test/run.sh
//     SHOTS=<dir> node test/helpers/queue-ghosts-check.mjs   ...and a PNG of each state, for a look
//
// One "name <US> want <US> got" row per check; test/run.sh does the comparing.
//
// WHAT IT PINS:
//   - web/ui/ghost-waits.js, asked directly: every kind of wait is an item, an answered one is not,
//     nothing leaves by age, and a ghost short of memory is not waiting on the owner;
//   - web/ui/queue-filter.js, asked directly: one project name in two profiles, or on two machines, is
//     two chips that read differently, and a store that throws leaves the filter working;
//   - the Queue: All, one chip per project with something in it, and Ghosts, each count the number of
//     cards its chip shows; one tap filters, the choice survives a reload, and a choice with nothing
//     left is All again. The chips scroll in their own row and the page never sideways;
//   - the Ghosts page's list has the same items in the same order as the Queue's Ghosts chip, with
//     the count on the way in; a tap opens that ghost's chat AT the item, not at its end;
//   - a held call shows what it would do and never its command line;
//   - with nothing waiting it says so, and with a machine that did not answer it names the machine
//     and does not say that nothing is waiting there;
//   - a server without /api/ghosts still has the whole Queue, with no Ghosts chip;
//   - sessions stopped on Claude Code's other-organization dialog are one card per profile: what to
//     pick once per direction, each session a link, and nothing on it, or on that session's own
//     prompt, that answers the dialog.
// RED ON, each on a copy of the tree with that one thing broken and its client built from it:
//   ghost-waits.js: an answered item kept; an item dropped at a day old; the order reversed; the
//     introduction's, the text's, or the status-only sign-in's item gone; one still "introducing"
//     once introduced; memory read as a wait; the id without its machine; the page named as a ghost
//     could be; no machine ever silent.
//   queue-filter.js: a key without its profile, or without its machine; every sign-in counted as
//     open; a ghost's own account counted beside its item; the choice not kept; a read that throws.
//   queue.jsx: the ghosts only under their chip, or under every chip; a choice with nothing left
//     kept, or come back to; the other chips gone while one is chosen; chips over an empty list; the
//     sign-ins not narrowed; a server without ghosts read as one that failed (it takes both guards
//     gone: `offers`, and the 404 caught); a failed read or a silent machine not said.
//   ghosts.jsx, session.jsx: a held call's own line shown; the chat not opened at the row, or not
//     when the row is older than the page it opens with; the address left at it; a count of 0 drawn;
//     no empty line; no way in from the drawer; the chips' room not held while they wait.
//   phone-screens.css: the chips wrapped, or left to widen the page; a chip under 44px.
// A STEP WAITS FOR EVERY READ ITS ROWS COME FROM. One waited for the machine's name and read the
// empty line too, which needs a second read, and was red on a slow runner with nothing broken. Each
// read (waiting, ghosts, logins, the chat's) was then made 1.5s late in turn, with every row green.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { ghostWaits, waitRoute, awayHosts, WAITS } from '../../web/ui/ghost-waits.js';
import { projectChips, projectKey, countedSignIns, ghostProjects, readChoice, keepChoice, ALL } from '../../web/ui/queue-filter.js';
import { SLUG_OK } from '../../lib/ghosts-model.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.resolve(process.env.WEB || path.join(ROOT, 'web'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const SHOTS = process.env.SHOTS || '';
const done = (code) => { process.stdout.write(rows.join('\n') + (rows.length ? '\n' : '')); process.exit(code); };

// ── the two shared functions ──
{
  const old = 1000;                      // 1970: nothing may leave for being old
  const g = (slug, more) => ({ name: slug, slug, created: old, status: 'ready', asks: [], holds: [], ...more });
  const of = (...ghosts) => ghostWaits({ ghosts }).map(w => `${w.key} ${w.kind} ${w.anchor}`.trim());
  is('waits · a question nobody answered', ['a/ask-1 ask ask-1'], of(g('a', { asks: [{ id: '1', at: old }] })));
  is('waits · ...and not one that was', [], of(g('a', { asks: [{ id: '1', at: old, answered: { kind: 'skip' } }] })));
  is('waits · a held call nobody answered', ['a/hold-1 hold hold-1'], of(g('a', { holds: [{ id: '1', at: old, state: null }] })));
  is('waits · ...and not one allowed or refused', [], of(g('a', { holds: [{ id: '1', at: old, state: 'allowed' }, { id: '2', at: old, state: 'no' }] })));
  is('waits · the question its introduction is on', ['a/intro intro'], of(g('a', { setup: { step: 'color', at: [old, old] } })));
  is('waits · ...and none once it is introduced', [], of(g('a', { setup: { step: 'done', at: [old] } })));
  is('waits · a sign-in it needs, by its own record or by its status alone', ['a/signin signin', 'b/signin signin'],
     of(g('a', { signin: { at: old } }), g('b', { status: 'signin' })));
  is('waits · a text it is waiting for', ['a/sms sms'], of(g('a', { sms: { at: old } })));
  is('waits · a ghost waiting for the machine\'s memory waits on nobody', [], of(g('a', { status: 'waiting', waitingFor: { en: 'x', es: 'x' }, waiting: { at: old } })));
  is('waits · one ghost with two is two, the longest wait first', ['a/hold-2 hold hold-2', 'a/ask-1 ask ask-1'],
     of(g('a', { asks: [{ id: '1', at: 20 }], holds: [{ id: '2', at: 10, state: null }] })));
  is('waits · a ghost of one name on two machines is two', ['a/signin', 'a@vm/signin'],
     ghostWaits({ ghosts: [g('a', { status: 'signin' }), g('a', { status: 'signin', host_key: 'vm' })] }).map(w => w.key));
  is('waits · nothing read yet is nothing, not a throw', '[][][]', JSON.stringify(ghostWaits(null)) + JSON.stringify(ghostWaits({})) + JSON.stringify(awayHosts(null)));
  is('waits · an item opens its ghost at its row, or its ghost', ['/ghosts/a/at/ask-1', '/ghosts/a%40vm'],
     [waitRoute({ ghost: 'a', anchor: 'ask-1' }), waitRoute({ ghost: 'a@vm', anchor: '' })]);
  is('waits · no ghost can be named what the list\'s page is', false, SLUG_OK.test(WAITS));

  const r = (project, profile) => ({ project, profile });
  const said = (list) => projectChips(list).map(c => [c.project, c.profile, c.n].filter(x => x !== '').join(' '));
  is('chips · one per project, counted, by name', ['acme-api 1', 'acme-web 2'], said([r('acme-web', 'work'), r('acme-api', 'work'), r('acme-web', 'work')]));
  is('chips · one name in two profiles is two, and each says its profile', ['acme-web personal 1', 'acme-web work 1'], said([r('acme-web', 'work'), r('acme-web', 'personal')]));
  is('chips · one name on two machines is two, told apart by its machine', ['acme-web 1', 'acme-web@vm 1'], said([r('acme-web', 'work'), r('acme-web@vm', 'work')]));
  is('chips · ...and their keys differ', 3, new Set([r('acme-web', 'work'), r('acme-web', 'personal'), r('acme-web@vm', 'work')].map(projectKey)).size);
  const login = (more) => ({ id: 'l', kind: 'account', status: 'needs-login', project: 'acme-web', profile: 'work', session: 'api-2', ...more });
  const count = (rows, items = [], waits = [], gh = new Set()) => countedSignIns(rows, items, waits, gh, 5000).map(x => `${x.project}/${x.profile}`);
  is('sign-ins · one still open is counted, one finished or run out is not', ['acme-web/work', 'acme-web/work'],
     count([login(), login({ status: 'pending', expires: 9000 }), login({ status: 'pending', expires: 1000 }), login({ status: 'done' }), login({ status: 'expired' })]));
  is('sign-ins · one with no profile is under its project\'s', ['acme-web/personal'], count([login({ profile: undefined })], [r('acme-web', 'personal')]));
  const roster = { project: 'ghosts', ghosts: [g('a', { status: 'signin' }), g('a', { project: 'ghosts', host_key: 'vm' })] };
  is('sign-ins · the ghosts\' own project is known on each machine', ['ghosts', 'ghosts@vm'], [...ghostProjects(roster)]);
  is('sign-ins · a ghost already in the list for its account is one need, not two; another machine\'s is its own', ['ghosts@vm/work'],
     count([login({ project: 'ghosts', session: 'a' }), login({ project: 'ghosts@vm', host_key: 'vm', session: 'a' })], [], ghostWaits(roster), ghostProjects(roster)));
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('no store here'); } });
  is('chips · a store that throws is All, and choosing still works', `${ALL} ok`, (() => { try { keepChoice('p/x/y'); return `${readChoice()} ok`; } catch (e) { return String(e); } })());
}

// ── the screens ──
// What each ghost waits for, put into the demo's roster on its way to the page: the shared fixture is
// what other checks were written against. The times sit among the fixture chat's own messages, so the
// question asked first is far above the end of that chat.
const SAY = {
  ask: 'Should the head count for the venue stay at 40?', later: 'Which address should the invoice go to?',
  raw: 'curl -s https://portal.example.com/pay --data amount=120',
};
// Both directions stopped at once, over two projects; then what is left when a row or a name is not
// on the pane.
const [ACME, SPARE] = ['dev@example.com (Acme)', 'dev@example.com (Acme Backup)'];
const off = (project, session, row, from = ACME, to = SPARE) => ({ project, session, sock: `cf-${project}`, row, from, to });
const STOPPED = {
  org: [off('acme-web', 'api-2', 'keep'), off('acme-web', 'docs-pass', 'keep'), off('acme-api', 'api-fix', 'keep', SPARE, ACME)],
  org2: [off('acme-web', 'api-2', 'copy'), off('acme-web', 'docs-pass', 'confirm'), off('acme-api', 'api-fix', '', '', '')],
};
const PAGE = `
  localStorage.setItem('gf.base', 'fixtures');
  const q = new URLSearchParams(location.search);
  if (q.get('lang')) localStorage.setItem('gfw.lang', q.get('lang'));
  if (q.get('mode')) localStorage.setItem('gf.fixture.uimode', q.get('mode'));
  if (q.get('paired')) localStorage.setItem('gf.fixture.paired', q.get('paired'));
  const real = window.fetch.bind(window);
  window.fetch = (url, opts) => {
    const u = String(url), sent = (j) => new Response(JSON.stringify(j), { status: 200 });
    // Held until the check lets go, not for a time: a page still unlocking used a timed one up.
    if (q.get('hold') && !window.__go && ['waiting', 'ghosts', 'logins'].some(f => u.includes('/fixtures/' + f + '.json')))
      return new Promise(r => { const n = setInterval(() => { if (window.__go) { clearInterval(n); r(); } }, 30); }).then(() => window.fetch(url, opts));
    if (u.includes('/fixtures/pane-ghosts-amber-otter.json')) return Promise.resolve(new Response('', { status: 404 }));
    if (u.includes('/fixtures/ghosts.json')) {
      if (q.get('ghosts') === 'broken') return Promise.resolve(new Response('', { status: 500 }));
      if (q.get('ghosts') === 'none') return Promise.reject(Object.assign(new Error('not found'), { status: 404 }));
      return real(url, opts).then(r => r.json()).then(j => {
        const by = (s) => j.ghosts.find(g => g.slug === s), at = 1787354500;
        if (q.get('waits') !== '0') {
          by('steady-heron').asks = [{ id: 'q1', at, q: ${JSON.stringify(SAY.ask)}, choices: ['Yes, 40', 'No'] },
            { id: 'q0', at: at - 10, q: 'Answered already', answered: { kind: 'text', text: 'Yes' } },
            { id: 'q2', at: at + 5000, q: ${JSON.stringify(SAY.later)} }];
          by('steady-heron').holds = [{ id: 'h1', at: at + 4000, tool: 'Bash', state: null, line: ${JSON.stringify(SAY.raw)}, input: ${JSON.stringify(SAY.raw)},
            acts: [{ kind: 'browser', origin: 'https://portal.example.com', role: 'button', via: 'click', action: 'click', reasons: ['submit', 'pay'], name: 'Pay now' }] }];
          Object.assign(by('amber-otter'), { status: 'signin', signin: { at: at + 6000 } });
          by('quiet-tern').sms = { at: at + 7000 };
          j.ghosts.push({ name: 'Brisk Finch', slug: 'brisk-finch', color: 'cyan', principal: false, created: at + 8000, role: '', heartbeat: 0, routines: [],
            status: 'starting', age: null, msg: '', card: null, setup: { step: 'role', from: 'Brisk Finch', name: 'Brisk Finch', color: 'cyan', role: null, at: [at + 8000, at + 8001, at + 8002] } });
        }
        if (q.get('hosts') === 'away') j.hosts = [{ key: 'laptop', label: 'laptop', self: true, online: true }, { key: 'vm', label: 'vm', self: false, online: false, last_seen: Math.floor(Date.now() / 1000) - 10800 }];
        return sent(j);
      });
    }
    if (u.includes('/fixtures/session-ghosts-steady-heron.json') && q.get('long')) return real(url, opts).then(r => r.json()).then(j => {
      const last = j.messages[j.messages.length - 1].ts;
      for (let i = 1; i <= 40; i++) j.messages.push({ ts: last + i, role: i % 2 ? 'user' : 'assistant', text: 'Line ' + i + ' of a long talk' });
      return sent(j);
    });
    if (u.includes('/fixtures/waiting.json') && (q.get('items') || window.__items)) return real(url, opts).then(r => r.json()).then(j => {
      const mode = window.__items || q.get('items');
      if (mode === 'none') j.items = [];
      if (mode === 'nowebs') j.items = j.items.filter(i => i.project !== 'acme-web');
      // One name in two profiles, with the same number in each; and enough projects to outrun a phone.
      if (mode === 'many') {
        const it = j.items.find(i => i.project === 'toolbox');
        j.items.push({ ...it, key: 'p2', profile: 'personal', text: 'pick the colour of the status line' });
        for (const project of ['billing-svc', 'scratch', 'acme-docs', 'acme-mobile']) j.items.push({ ...it, project, key: 'm-' + project, id: '1' });
      }
      return sent(j);
    });
    if (u.includes('/fixtures/logins.json') && /^org/.test(q.get('logins') || '')) return Promise.resolve(sent({ items: [], accounts: 2, hosts: 1,
      stopped: [{ id: 'org-work', profile: 'work', host: 'laptop', host_key: '', sessions: ${JSON.stringify(STOPPED)}[q.get('logins')] }] }));
    // A server's rows all say their profile, and the demo's items do not.
    if (u.includes('/fixtures/waiting.json') && /^org/.test(q.get('logins') || '')) return real(url, opts).then(r => r.json()).then(j => sent({ ...j, items: j.items.map(i => ({ ...i, profile: 'work' })) }));
    if (u.includes('/fixtures/pane-acme-api-api-fix.json') && q.get('logins') === 'org') return real(url, opts).then(r => r.json()).then(j =>
      sent({ ...j, prompt: { kind: 'org', agent: 'claude', tool: '', command: '', question: 'This session belongs to another organization.', options: [], fingerprint: 'f1',
        org: { row: 'keep', from: '${SPARE}', to: '${ACME}' } } }));
    // A sign-in open in a project that has items and in one that has none, and one that ran out.
    if (u.includes('/fixtures/logins.json') && q.get('logins')) return Promise.resolve(sent({ items: [
      { id: 'l1', kind: 'account', status: 'needs-login', provider: 'Claude account sign-in', server: 'Claude account', project: 'acme-web', session: 'api-2' },
      { id: 'l2', kind: 'account', status: 'needs-login', provider: 'Claude account sign-in', server: 'Claude account', project: 'scratch', session: 'master' },
      { id: 'l3', kind: 'oauth', status: 'expired', provider: 'docs', server: 'docs', project: 'acme-api', session: 'master' }] }));
    return real(url, opts);
  };`;

// One browser per width, both at once: they share nothing but the static files, and one after the
// other was a minute.
async function look(at, size, srv, rows) {
  const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
  let b = null;
  try {
    b = await launch({ width: 1280, height: 800, scale: 1, mobile: false,
      args: ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'] });
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { process.stdout.write('no chrome\n'); process.exit(0); }
    throw e;
  }
  try {
  await b.call('Network.setBypassServiceWorker', { bypass: true });
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') console.error('page threw:', ((p.exceptionDetails && (p.exceptionDetails.exception?.description || p.exceptionDetails.text)) || '').split('\n')[0]);
  });
  const ev = (fn, ...a) => b.evaluate(fn, ...a);
  async function until(cond, ms = 8000) {
    const t0 = Date.now();
    let v = await cond();
    while (!v && Date.now() - t0 < ms) { await sleep(80); v = await cond(); }
    return v;
  }
  async function shot(name) {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = 'hidden'; return null; });
    const r = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = ''; return null; });
  }
  const clear = () => ev(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} return null; });
  const enter = () => until(() => ev(() => {
    const e = [...document.querySelectorAll('button')].find(x => /^(continue without it|continuar sin)/i.test(x.textContent.trim()));
    if (e) e.click();
    return !!document.querySelector('.app .main');
  }), 10000);
  let n = 0;
  async function open(size, query, hash, { keep = false } = {}) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: size.touch });
    await b.call('Emulation.setTouchEmulationEnabled', { enabled: size.touch, ...(size.touch ? { maxTouchPoints: 5 } : {}) });
    if (!keep) { await b.call('Page.navigate', { url: `${srv.base}/index.html?blank=${++n}` }); await sleep(250); await clear(); }
    await b.call('Page.navigate', { url: `${srv.base}/index.html?${query}&n=${++n}${hash}` });
    await enter();
  }
  const queue = () => ev(() => {
    const main = document.querySelector('.main'), row = document.querySelector('.queue-chips');
    return {
      chips: [...document.querySelectorAll('.queue-chips button')].map(x => x.textContent.replace(/\s+/g, ' ').trim()),
      on: (document.querySelector('.queue-chips [aria-pressed="true"]')?.textContent || '').replace(/\s+/g, ' ').trim(),
      cards: document.querySelectorAll('.extra-grid > .extra-card').length,
      leads: [...document.querySelectorAll('.foryou-card, .extra-card:not(.ghost-wait)')].map(c => (c.querySelector('h3') || {}).textContent || ''),
      waits: [...document.querySelectorAll('.ghost-wait')].map(c => c.dataset.wait),
      said: document.querySelector('.page')?.textContent || '',
      empty: (document.querySelector('.page .empty')?.textContent || '').trim(),
      away: [...document.querySelectorAll('.waits-away')].map(x => x.textContent.trim()),
      sideways: document.documentElement.scrollWidth > innerWidth || !!main && main.scrollWidth > main.clientWidth,
      rowScrolls: !!row && row.scrollWidth > row.clientWidth, rowTall: row ? row.offsetHeight : 0,
      hit: Math.min(...[...document.querySelectorAll('.queue-chips button')].map(x => x.offsetHeight)),
    };
  });
  const press = (sel, text) => ev((s, tx) => {
    const x = [...document.querySelectorAll(s)].find(e => !tx || e.textContent.replace(/\s+/g, ' ').trim().startsWith(tx));
    if (!x) return false; x.click(); return true;
  }, sel, text);
  async function step(name, fn) {
    try { await fn(); } catch (e) { is(`${name}: ran to the end`, 'yes', String((e && e.message) || e).slice(0, 160)); }
  }
  const settled = async (count) => { await until(async () => (await queue()).cards === count); await sleep(150); return queue(); };

  const ORDER = ['steady-heron/ask-q1', 'steady-heron/hold-h1', 'steady-heron/ask-q2', 'amber-otter/signin', 'quiet-tern/sms', 'brisk-finch/intro'];
    await step(`${at} · the queue`, async () => {
      await open(size, 'lang=en', '#/queue');
      const all = await settled(11);
      is(`${at} · All first, a chip per project, then Ghosts, each with its count`, ['All 11', 'acme-api 1', 'acme-web 3', 'toolbox 1', 'Ghosts 6'], all.chips);
      is(`${at} · it opens on All, with every card`, 'All 11 / 11', `${all.on} / ${all.cards}`);
      is(`${at} · the ghosts' items are in All, after the leads'`, ORDER, all.waits);
      is(`${at} · nothing scrolls the page sideways`, false, all.sideways);
      if (at === 'phone') is('phone · a chip is a full target', true, all.hit >= 44);
      await shot(`${at}-queue-all-en`);
      await press('.queue-chips button', 'acme-web');
      const web = await settled(3);
      is(`${at} · one tap on a project's chip shows that project's cards alone, as many as it counts`, 'acme-web 3 / 3 / 0', `${web.on} / ${web.cards} / ${web.waits.length}`);
      is(`${at} · ...every chip and count staying`, all.chips, web.chips);
      await shot(`${at}-queue-project-en`);
      await open(size, 'lang=en', '#/queue', { keep: true });
      is(`${at} · the choice survives a reload`, 'acme-web 3 / 3', await settled(3).then(q => `${q.on} / ${q.cards}`));
      await ev(() => { window.__items = 'nowebs'; return null; });
      const back = await settled(8);
      is(`${at} · a project with nothing left falls back to All`, 'All 8 / 8', `${back.on} / ${back.cards}`);
      await ev(() => { window.__items = ''; return null; });
      const again = await settled(11);
      is(`${at} · ...and its next item does not take the list away from who is reading All`, 'All 11', again.on);
      await press('.queue-chips button', 'Ghosts');
      const gh = await settled(6);
      is(`${at} · the Ghosts chip shows what the ghosts wait for, and nothing else`, `Ghosts 6 / ${ORDER.join()} / 0`, `${gh.on} / ${gh.waits.join()} / ${gh.leads.length}`);
      is(`${at} · a held call never shows its command line`, false, gh.said.includes('curl') || gh.said.includes('amount=120'));
      await shot(`${at}-queue-ghosts-en`);
    });
    // WHILE IT WAITS, the chips' row is held, so neither it nor the first card moves when it lands.
    await step(`${at} · while it waits`, async () => {
      await open(size, 'lang=en&hold=1', '#/queue');
      const at0 = (sel) => ev((q) => { const x = document.querySelector(q); if (!x) return null; const r = x.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; }, sel);
      const row = await until(() => at0('.sk-chips')), card = await at0('.extra-grid.sk');
      await sleep(300); await shot(`${at}-queue-waiting-en`);
      await ev(() => { window.__go = 1; return null; });
      await settled(11);
      is(`${at} · the chips land where their room was held, as tall`, row, await at0('.queue-chips:not(.sk-chips)'));
      is(`${at} · ...and the first card where its skeleton stood`, card && card[0], (await at0('.extra-grid > .extra-card') || [])[0]);
    });
    await step(`${at} · many projects`, async () => {
      await open(size, 'lang=en&items=many&paired=online', '#/queue');
      const q = await settled(17);
      is(`${at} · one name in two profiles is two chips that read differently`, ['toolbox · personal 1', 'toolbox · work 1'], q.chips.filter(c => c.startsWith('toolbox')));
      is(`${at} · one name on two machines too`, ['billing-svc 1', 'billing-svc · vm 1'], q.chips.filter(c => c.startsWith('billing-svc')).sort());
      is(`${at} · the page is never wider than the screen`, false, q.sideways);
      if (at === 'phone') is('phone · the chips are one row that scrolls by itself', 'true true', `${q.rowScrolls} ${q.rowTall < 60}`);
      await shot(`${at}-queue-many-en`);
      await press('.queue-chips button', 'toolbox · personal');
      const t = await settled(1);
      is(`${at} · ...and each shows its own item, the numbers being the same in both`, 'true false', `${/colour of the status line/.test(t.said)} ${/kpi-report/.test(t.said)}`);
    });
    await step(`${at} · the ghosts' own list`, async () => {
      await open(size, 'lang=en', '#/ghosts');
      const link = await until(() => ev(() => document.querySelector('.ghost-roster .ghost-waits-link .badge')?.textContent || ''));
      is(`${at} · the way in says how many`, '6', link);
      if (at === 'phone') await shot('phone-ghosts-roster-en');
      await press('.ghost-roster .ghost-waits-link');
      await until(() => ev(() => document.querySelectorAll('.ghost-waits .ghost-wait').length === 6));
      const l = await ev(() => ({ hash: location.hash, waits: [...document.querySelectorAll('.ghost-waits .ghost-wait')].map(c => c.dataset.wait), title: document.querySelector('.ghost-waits h2').textContent,
        kinds: [...document.querySelectorAll('.ghost-waits .ghost-wait')].map(c => c.querySelector('.badge, .pill, [class*=pill]')?.textContent.trim() || ''), text: document.querySelector('.ghost-waits').textContent }));
      is(`${at} · the list is the Queue's own, item for item`, ORDER, l.waits);
      is(`${at} · ...on a page of its own, by its name`, '#/ghosts/_waiting Waiting on you', `${l.hash} ${l.title}`);
      is(`${at} · ...with no command line on it either`, false, l.text.includes('curl'));
      await shot(`${at}-pendientes-en`);
      await press('.ghost-waits .ghost-wait', '');
      // It opens at the question, asked near the top of the chat, and not at the chat's end.
      const where = () => ev(() => {
        const box = document.querySelector('.ghost-pane .chat'), el = box && [...box.children].find(c => c.dataset.k === 'ask-q1');
        if (!el) return null;
        const r = el.getBoundingClientRect(), v = box.getBoundingClientRect();
        return { seen: r.top >= v.top - 1 && r.bottom <= v.bottom + 1, end: box.scrollHeight - box.scrollTop - box.clientHeight < 60, text: el.textContent, lit: el.hasAttribute('data-lit'), tall: box.scrollHeight > box.clientHeight + 100 };
      });
      await until(async () => (await where())?.seen);
      const first = await where();
      await shot(`${at}-chat-at-item-en`);
      await sleep(900);
      const w = await where();
      is(`${at} · a tap opens that ghost's chat at the item`, 'true false true', w && `${w.seen} ${w.end} ${w.text.includes(SAY.ask)}`);
      is(`${at} · ...the row lit for a moment, in a chat long enough to prove it`, 'true true', first && `${first.lit} ${first.tall}`);
      is(`${at} · ...and the address is the ghost's own again`, '#/ghosts/steady-heron', await ev(() => location.hash));
      await ev(() => { history.back(); return null; });
      is(`${at} · back is the list`, true, await until(() => ev(() => location.hash === '#/ghosts/_waiting' && document.querySelectorAll('.ghost-waits .ghost-wait').length === 6)));
    });
  await step(`${at} · nothing waiting`, async () => {
      await open(size, 'lang=en&waits=0', '#/ghosts/_waiting');
      const e = await until(() => ev(() => document.querySelector('.ghost-waits .empty')?.textContent.trim() || ''));
      is(`${at} · the list with nothing on it says so`, 'Nothing is waiting on you. When a ghost needs an answer, it shows up here.', e);
      is(`${at} · ...and the way in has no number`, 0, await ev(() => document.querySelectorAll('.ghost-waits-link .badge').length));
      await shot(`${at}-pendientes-empty-en`);
    if (at !== 'phone') return;
    await open(size, 'lang=en&waits=0&items=none', '#/queue');
    await until(async () => (await queue()).empty);
    is('phone · an empty Queue has no chips and says nothing is waiting', '0 Nothing is waiting on you', await queue().then(q => `${q.chips.length} ${q.empty}`));
    await shot('phone-queue-empty-en');
  });
  await step(`${at} · a machine that did not answer`, async () => {
    if (at === 'desk') {
      await open(size, 'lang=en&hosts=away', '#/ghosts/_waiting');
      is('desk · the ghosts\' list names a machine that did not answer', 1, await until(() => ev(() => document.querySelectorAll('.ghost-waits .waits-away').length)));
      await shot('desk-pendientes-away-en');
      return;
    }
    await open(size, 'lang=en&waits=0&items=none&paired=offline&hosts=away', '#/queue');
    // The first read to land names the machine; the empty line waits for both.
    await until(async () => { const x = await queue(); return x.away.length && x.empty; });
    const q = await queue();
    is('phone · the Queue names a machine that did not answer, once', ['vm is not answering, so what waits on you there is not on this list. Last seen 3 h ago.'], q.away);
    is('phone · ...and does not say nothing is waiting', 'Nothing is waiting on you from the machines that answered', q.empty);
    await shot('phone-queue-away-en');
  });
  if (at === 'phone') await step('a server without ghosts', async () => {
    await open(size, 'lang=en&ghosts=none', '#/queue');
    await settled(5);
    const q = await queue();
    is('phone · a Queue whose server has no ghosts is the whole Queue', 'All 5 / 5 / false / 0', `${q.on} / ${q.cards} / ${q.chips.some(c => c.startsWith('Ghosts'))} / ${q.away.length}`);
    await open(size, 'lang=en&ghosts=broken', '#/queue');
    // The ghosts' failure can be in before the Queue's own items are.
    await until(async () => { const x = await queue(); return x.away.length && x.on; });
    is('phone · ...and one that has them and could not say is said, under a Queue that still has its own', 'All 5 / The ghosts could not be read, so what they need from you is not on this list.',
       await queue().then(x => `${x.on} / ${x.away.join()}`));
  });
  if (at === 'phone') await step('sign-ins', async () => {
    await open(size, 'lang=en&logins=1', '#/queue');
    const q = await settled(14);
    is('phone · an open sign-in is counted under its project, one that ran out is not', ['All 13', 'acme-api 1', 'acme-web 4', 'scratch 1', 'toolbox 1', 'Ghosts 6'], q.chips);
    await shot('phone-queue-signins-en');
    await press('.queue-chips button', 'acme-web');
    is('phone · ...and is one of the cards its chip shows', '4', await settled(4).then(x => String(x.cards)));
    await press('.queue-chips button', 'Ghosts');
    is('phone · ...and no sign-in is under Ghosts, which is the ghosts\' own list', '6', await settled(6).then(x => String(x.cards)));
  });
  await step(`${at} · stopped on the other-organization dialog`, async () => {
    const wide = size.touch ? size : { w: 1440, h: 900, touch: false };
    const card = () => ev(() => [...document.querySelectorAll('.org-stopped')].map(c => ({ title: c.querySelector('h3').textContent,
      remembers: /remembers/.test(c.textContent), groups: [...c.querySelectorAll('.org-group')].map(g => ({ steps: [...g.querySelectorAll('.org-steps li')].map(x => x.textContent), to: [...g.querySelectorAll('a')].map(a => a.getAttribute('href')) })),
      keys: c.querySelectorAll('button, input').length, low: Math.min(...[...c.querySelectorAll('a')].map(a => a.offsetHeight)), wide: c.scrollWidth > c.clientWidth })));
    await open(wide, 'lang=en&logins=org', '#/queue');
    const q = await settled(12), [c, ...more] = await card();
    is(`${at} · three stopped sessions of one profile are one card, counted under each project`, ['All 12', 'acme-api 2', 'acme-web 4', 'toolbox 1', 'Ghosts 6'], q.chips);
    is(`${at} · ...one card, and how many`, '0 / 3 sessions are stopped', `${more.length} / ${c.title}`);
    is(`${at} · ...what to pick, once per direction, in the dialog's own words`, [[ACME, SPARE], [SPARE, ACME]].map(([a, b]) =>
      [`Move to “Continue, and don't ask again for ${a} → ${b}” and press Enter.`, 'On the next screen, move to “Continue” and press Enter.']), c.groups.map(g => g.steps));
    is(`${at} · ...each session a way to it, under its own direction`, [['#/p/acme-web/s/api-2', '#/p/acme-web/s/docs-pass'], ['#/p/acme-api/s/api-fix']], c.groups.map(g => g.to));
    is(`${at} · ...with nothing on it that answers the dialog, a thumb's row each, and nothing past its edge`, '0 / true / false / false', `${c.keys} / ${c.low >= 44} / ${c.wide} / ${q.sideways}`);
    await shot(`${at}-org-en`);
    await press('.queue-chips button', 'acme-web'); await settled(4);
    is(`${at} · ...under one project, that project's sessions only`, [['#/p/acme-web/s/api-2', '#/p/acme-web/s/docs-pass']], await card().then(x => x[0].groups.map(g => g.to)));
    await open(wide, 'lang=en&logins=org2', '#/queue'); await settled(12);
    is(`${at} · no such row on the pane: the Copy row; the second screen: Continue; not read: said`, [`Move to “Copy to ${SPARE} and continue” and press Enter.`,
      'It is already on the second screen: move to “Continue” and press Enter.', 'Its rows could not be read from here. Read them there before you press anything.'],
      await card().then(x => x[0].groups.flatMap(g => g.steps)));
    is(`${at} · ...and "don't ask again" is explained only where a session has that row`, 'true / false', `${c.remembers} / ${await card().then(x => x[0].remembers)}`);
    await shot(`${at}-org-rows-en`);
    const ask = () => until(() => ev(() => { const a = document.querySelector('.ask .org-steps')?.closest('.ask'); return a && `${a.querySelectorAll('button, input').length} / ${a.querySelector('.org-steps li').textContent}`; }));
    await open(wide, 'lang=en&logins=org', '#/p/acme-api/s/api-fix');
    is(`${at} · the session's own prompt says the same, with nothing to tap`, `0 / Move to “Continue, and don't ask again for ${SPARE} → ${ACME}” and press Enter.`, await ask());
    await shot(`${at}-org-session-en`);
    if (!SHOTS) return;
    await open(wide, 'lang=es&logins=org', '#/queue'); await settled(12); await shot(`${at}-org-es`);
    await open(wide, 'lang=es&logins=org2', '#/queue'); await settled(12); await shot(`${at}-org-rows-es`);
    await open(wide, 'lang=es&logins=org', '#/p/acme-api/s/api-fix'); await ask(); await shot(`${at}-org-session-es`);
  });
  await step(`${at} · in Spanish, and Ghosts-only`, async () => {
      await open(size, 'lang=es', '#/queue');
      const q = await settled(11);
      is(`${at} · es · the chips`, 'Todos 11', q.chips[0]);
      await shot(`${at}-queue-all-es`);
      await press('.queue-chips button', 'acme-web'); await settled(3); await shot(`${at}-queue-project-es`);
      await press('.queue-chips button', 'Ghosts'); await settled(6); await shot(`${at}-queue-ghosts-es`);
      await open(size, 'lang=es', '#/ghosts/_waiting');
      await until(() => ev(() => document.querySelectorAll('.ghost-waits .ghost-wait').length === 6));
      is(`${at} · es · the page's name`, 'Pendientes', await ev(() => document.querySelector('.ghost-waits h2')?.textContent));
      await shot(`${at}-pendientes-es`);
      await open(size, 'lang=es', '#/ghosts/steady-heron/at/hold-h1');
      const litAt = (k) => until(() => ev((key) => { const x = document.querySelector(`.chat > [data-k="${key}"]`); if (!x || !x.hasAttribute('data-lit')) return false; const r = x.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }, k));
      is(`${at} · es · a held call opens at its own row`, true, await litAt('hold-h1'));
      await shot(`${at}-chat-at-hold-es`);
      await open(size, 'lang=es&waits=0', '#/ghosts/_waiting');
      await until(() => ev(() => !!document.querySelector('.ghost-waits .empty'))); await shot(`${at}-pendientes-empty-es`);
    if (at !== 'phone') return;
    // The question that waited longest is the likeliest to be older than the page the chat opens with.
    await open(size, 'lang=es&long=1', '#/ghosts/steady-heron');
    await until(() => ev(() => document.querySelectorAll('.chat > .msg').length >= 20));
    is('phone · a question older than the first page is not in a chat opened at its end', false, await ev(() => !!document.querySelector('.chat > [data-k="ask-q1"]')));
    await open(size, 'lang=es&long=1', '#/ghosts/steady-heron/at/ask-q1');
    is('phone · ...and is where the chat opens when it is what was tapped', true, await litAt('ask-q1'));
    await open(size, 'lang=es&mode=ghosts', '#/ghosts/_waiting');
    is('phone · Ghosts-only has the page', true, await until(() => ev(() => document.querySelectorAll('.ghost-waits .ghost-wait').length === 6)));
    await shot('phone-ghosts-only-pendientes-es');
    await press('.ghost-waits .ghost-menu');
    is('phone · ...and its drawer has the way in, with the count', '6', await until(() => ev(() => document.querySelector('.ghost-drawer .ghost-waits-link .badge')?.textContent || '')));
    await sleep(300); await shot('phone-ghosts-only-drawer-es');
  });
  } catch (e) {
    is(`${at} · queue-ghosts-check ran to the end`, 'yes', String((e && e.stack) || e).split('\n')[0].slice(0, 200));
  } finally { try { await b.close(); } catch {} }
}

const srv = await serveDir(WEB);
const phone = [], desk = [];
try {
  await Promise.all([look('phone', { w: 390, h: 844, touch: true }, srv, phone), look('desk', { w: 1280, h: 800, touch: false }, srv, desk)]);
} catch (e) {
  is('queue-ghosts-check ran to the end', 'yes', String((e && e.stack) || e).split('\n')[0].slice(0, 200));
} finally { try { await srv.close(); } catch {} }
rows.push(...phone, ...desk);
done(0);
