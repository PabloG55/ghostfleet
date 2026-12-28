#!/usr/bin/env node
// test/helpers/queue-ghosts-check.mjs — THE QUEUE'S CHIPS, and WHAT THE GHOSTS WAIT ON THE OWNER FOR,
// in a real browser at a phone's width and at a desk's, on the fixture backend.
//
//     node test/helpers/queue-ghosts-check.mjs               rows for test/run.sh
//     SHOTS=<dir> node test/helpers/queue-ghosts-check.mjs   ...and a PNG of each state, for a look
//     STEPS=<regexp> …                                       only the steps so named, for a look by hand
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
//   - twelve requests of one ghost, unanswered: all twelve in the Queue, in the list and in its chat, each
//     still asking, and the box to write to it open under them;
//   - Claude's own question before a new ghost starts is an item until it is answered, with a Yes or a No: in the
//     list, on the way in and under the Queue's Ghosts, and a tap opens the question;
//   - with nothing waiting it says so, and with a machine that did not answer it names the machine
//     and does not say that nothing is waiting there;
//   - a server without /api/ghosts still has the whole Queue, with no Ghosts chip;
//   - the Reply window is padded as its siblings are, and an answer is optimistic: the window closes and
//     the card leaves before the server has answered, a refusal or a lost line brings both back with what
//     was typed, and one item is never sent twice;
//   - sessions stopped on Claude Code's other-organization dialog are one card per profile: what to
//     pick once per direction, under the names of the sessions it is for, each a link, and nothing on
//     it, or on that session's own prompt, that answers the dialog. A project's Queue tab has it with
//     that project's sessions alone, one more in its count; the sign-ins page has it whole;
//   - a machine whose disk is filling up is one card, under All and counted there: what is free, what
//     could go with its size (or that it was not measured), and the way to the lead that has the list.
//     It is on no project's chip, page or count, and not on the sign-ins page. And a new session
//     refused for want of room keeps its sheet open and says so, on the lines it was written on;
//   - A PROJECT'S OWN PAGE has a Queue tab: that project's items and sign-ins and nobody else's (one name
//     in another profile, and on another machine, is another project), as many as its count and as its
//     chip on the Queue. It leaves the Queue's remembered choice alone; an item answered in either is out
//     of both, even while the read after the answer is still on its way; the address, a reload and back
//     treat it as the other tabs; and its four tabs fit a 360 px phone, a late count moving none of them.
// RED ON, each on a copy of the tree with that one thing broken and its client built from it:
//   ghost-waits.js: Claude's own question left out (18), or kept after a No (1); an answered item kept; an item dropped at a day old; the order reversed; the
//     introduction's, the text's, or the status-only sign-in's item gone; one still "introducing"
//     once introduced; memory read as a wait; the id without its machine; the page named as a ghost
//     could be; no machine ever silent; only a ghost's first four requests taken (8 of the twelve's).
//   queue-filter.js: a key without its profile, or without its machine; every sign-in counted as
//     open; a ghost's own account counted beside its item; the choice not kept; a read that throws.
//   queue.jsx: the ghosts only under their chip, or under every chip; a choice with nothing left
//     kept, or come back to; the other chips gone while one is chosen; chips over an empty list; the
//     sign-ins not narrowed; a server without ghosts read as one that failed (it takes both guards
//     gone: `offers`, and the 404 caught); a failed read or a silent machine not said.
//   ghosts.jsx, session.jsx: only a ghost's first four requests drawn in its chat (4 of the twelve's); a
//     held call's own line shown; the chat not opened at the row, or not
//     when the row is older than the page it opens with; the address left at it; a count of 0 drawn;
//     no empty line; no way in from the drawer; the chips' room not held while they wait.
//   a project's Queue tab: its items matched by name without the profile, or without the machine; the last project
//     of a name for the first; sign-ins or the ghosts' waits left out of the count; opening it written down
//     as the Queue's choice; chips drawn in it; an answer remembered by the screen it was given on; the
//     list drawn before all of it was read; a failed read (the ghosts' too, on their own page), or a machine away, told as nothing waiting; no
//     address of its own; the tab replacing the page it was opened from; the count in the line of the word,
//     or on top of it; a bar wider than the phone. And, on the code as first written, the sign-ins' read
//     not kept between screens, which took count and cards away on every visit until it came back.
//   phone-screens.css: the chips wrapped, or left to widen the page; a chip under 44px.
//   disk-low.jsx, queue.jsx, ui.css: the disk's card under every chip and on a project's page, or not
//     counted; a size not measured written as one; no line for the rest, for whose disk or for nothing
//     found; a button that removes; a size past the card's edge; a link under 44px; a refusal run into
//     one paragraph.
// A STEP WAITS FOR EVERY READ ITS ROWS COME FROM. One waited for the machine's name and read the
// empty line too, which needs a second read, and was red on a slow runner with nothing broken. Each
// read (waiting, ghosts, logins, the chat's) was then made 1.5s late in turn, with every row green.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir, bypassWorker } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import { ghostWaits, waitRoute, awayHosts, WAITS } from '../../web/ui/ghost-waits.js';
import { projectChips, projectKey, countedSignIns, ghostProjects, pageProject, projectShare, readChoice, keepChoice, ALL } from '../../web/ui/queue-filter.js';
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
  is('waits · Claude\'s own question before it starts', ['a/opening opening'], of(g('a', { status: 'need-you', opening: { at: old, why: 'consent', state: 'asking' } })));
  is('waits · ...with no session up too, as after a restart of the machine', ['a/opening opening'], of(g('a', { status: 'stopped', card: null, opening: { at: old, why: 'consent', state: 'asking' } })));
  is('waits · ...and not one answered, with a Yes or with a No', [], of(g('a', { opening: { at: old, why: 'consent', state: 'up' } }), g('b', { status: 'stopped', opening: { at: old, why: 'consent', state: 'no' } })));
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
  // ── one project's share of it, for its own page ──
  const fleet = [{ name: 'acme-web', profile: 'work' }, { name: 'acme-web', profile: 'personal' }, { name: 'acme-web@vm', profile: 'personal' }];
  is('page · a page is the first project of its name, as the server answers it', ['work', 'personal'], ['acme-web', 'acme-web@vm'].map(n => pageProject(n, fleet, { profile: 'other' }).profile));
  is('page · ...its own sessions say which before the list is in, and until then nobody knows', ['personal', null], [pageProject('acme-web', null, { profile: 'personal' }).profile, pageProject('acme-web', null, null)]);
  const held = [r('acme-web', 'work'), r('acme-web', 'personal'), r('acme-web@vm', 'personal'), r('acme-web', undefined), r('acme-api', 'work')];
  const share = (name, more = {}) => { const s = projectShare(pageProject(name, fleet, null), { items: held, ...more }); return [s.n, ...[...s.rows, ...s.logins].map(x => `${x.project}/${x.profile || ''}`)]; };
  is('page · it holds its own items, not those of its name in another profile or on another machine', [2, 'acme-web/work', 'acme-web/'], share('acme-web'));
  is('page · ...and another machine\'s holds that machine\'s', [1, 'acme-web@vm/personal'], share('acme-web@vm'));
  is('page · ...and counts its sign-ins with them', [3, 'acme-web/work', 'acme-web/', 'acme-web/work'], share('acme-web', { logins: [login(), login({ profile: 'personal' })] }));
  is('page · a page whose profile is not known yet counts nothing', 0, projectShare(null, { items: held }).n);
  is('page · what the ghosts wait for is on the page of the project they live in, each machine\'s its own, and on no other', [1, 0, 0],
     ['ghosts', 'ghosts@vm', 'acme-web'].map(n => projectShare({ project: n, profile: 'work' }, { waits: ghostWaits(roster), ghosts: roster }).n));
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
// Twelve requests of one ghost, of the kinds its guard holds.
const press12 = (name, reasons) => ({ kind: 'browser', origin: 'https://portal.example.com', role: 'button', via: 'click', action: 'click', reasons, name });
const TWELVE = [press12('Pay now', ['submit', 'pay']), { kind: 'http', method: 'DELETE', host: 'orders.example.com', path: '/orders/7', reasons: ['data'] },
  { kind: 'program', program: 'email', reasons: ['message'] }, { kind: 'file', op: 'delete', path: '/home/dev/acme-web/old-prices.csv', reasons: ['data'] },
  press12('Send to supplier', ['submit', 'send']), { kind: 'http', method: 'POST', host: 'orders.example.com', path: '/invoices', reasons: ['money'] },
  press12('Delete draft', ['delete']), { kind: 'http', method: 'DELETE', host: 'orders.example.com', path: '/orders/12', reasons: ['data'] },
  { kind: 'program', program: 'email', reasons: ['message'] }, press12('Place order', ['submit', 'pay']),
  { kind: 'file', op: 'delete', path: '/home/dev/acme-web/march-list-with-a-name-longer-than-the-others.csv', reasons: ['data'] }, press12('Confirm booking', ['submit'])];
// One machine's disk with every kind of row, and a second machine's with nothing that could go.
const DISK = [
  { id: '/@1', free: 7.4e9, limit: 10e9, at: 1, total: 12, lead: 'acme-api', host: 'laptop', host_key: '', items: [
    { kind: 'worktree', project: 'acme-api', name: 'fix-csv', bytes: 3.1e9, state: 'merged', pr: 77 },
    { kind: 'docker', project: 'acme-api', name: 'fix-csv', bytes: 1.84e9, state: 'merged', pr: 77, containers: 2, volumes: 1 },
    { kind: 'worktree', project: 'acme-web', name: 'nav-menu-with-a-long-name-of-its-own', bytes: 812e6, state: 'closed', pr: 41 },
    { kind: 'worktree', project: 'toolbox', name: 'spike', bytes: 4e5, state: 'nothing' },
    { kind: 'worktree', project: 'acme-web', name: 'old-nav', bytes: null, state: 'pushed' }] },
  { id: '/@2', free: 2e9, limit: 10e9, at: 1, total: 0, lead: '', host: 'vm', host_key: 'vm', items: [] }];
const NO_ROOM = `not enough disk space for a new worktree: 737 MB free, 1.4 GB needed (412 MB of files, plus 1 GB to work in).
  See what can go:  cd /home/dev/acme-web && fleet-clean -s cf-acme-web   (a dry run: it removes nothing without --go)
  Start it anyway:  fleet-spawn side-panel --ignore-disk
  Nothing was created.`;
const PAGE = `
  localStorage.setItem('gf.base', 'fixtures');
  const q = new URLSearchParams(location.search);
  if (q.get('lang')) localStorage.setItem('gfw.lang', q.get('lang'));
  if (q.get('mode')) localStorage.setItem('gf.fixture.uimode', q.get('mode'));
  if (q.get('paired')) localStorage.setItem('gf.fixture.paired', q.get('paired'));
  if (q.get('room') === '0') localStorage.setItem('gf.fixture.spawnRefusal', ${JSON.stringify(NO_ROOM)});
  const real = window.fetch.bind(window);
  window.fetch = (url, opts) => {
    const u = String(url), sent = (j) => new Response(JSON.stringify(j), { status: 200 });
    // Held until the check lets go, not for a time: a page still unlocking used a timed one up.
    if ((q.get('hold') || window.__hold) && !window.__go && ['waiting', 'ghosts', 'logins'].some(f => u.includes('/fixtures/' + f + '.json')))
      return new Promise(r => { const n = setInterval(() => { if (window.__go) { clearInterval(n); r(); } }, 30); }).then(() => window.fetch(url, opts));
    if (u.includes('/fixtures/pane-ghosts-amber-otter.json') && q.get('waits') !== 'opening') return Promise.resolve(new Response('', { status: 404 }));
    if (u.includes('/fixtures/ghosts.json')) {
      if (q.get('ghosts') === 'broken') return Promise.resolve(new Response('', { status: 500 }));
      if (q.get('ghosts') === 'none') return Promise.reject(Object.assign(new Error('not found'), { status: 404 }));
      return real(url, opts).then(r => r.json()).then(j => {
        const by = (s) => j.ghosts.find(g => g.slug === s), at = 1787354500;
        // The demo's own ghost stands on Claude's question. Every list here but one is without it.
        if (q.get('waits') !== 'opening') delete by('amber-otter').opening;
        // A request every two minutes, none answered, and one in the middle that was.
        if (q.get('waits') === '12') {
          by('steady-heron').holds = ${JSON.stringify(TWELVE)}.map((a, i) => ({ id: 'w' + (i + 1), at: at + i * 120, tool: 'Bash', state: null, line: 'x', input: 'x', acts: [a] }));
          by('steady-heron').holds.splice(5, 0, { id: 'done', at: at + 610, tool: 'Bash', state: 'once', answeredAt: at + 640, line: 'x', input: 'x', acts: [${JSON.stringify(TWELVE)}[0]] });
          j.ghosts = j.ghosts.filter(g => g.slug === 'steady-heron' || !(g.asks || []).length);
        } else if (!['0', 'opening'].includes(q.get('waits'))) {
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
    if (u.includes('/fixtures/waiting.json') && q.get('items') === 'broken') return Promise.resolve(new Response('', { status: 500 }));
    if (u.includes('/fixtures/waiting.json') && (q.get('items') || window.__items)) return real(url, opts).then(r => r.json()).then(j => {
      const mode = window.__items || q.get('items');
      if (mode === 'none') j.items = [];
      if (mode === 'nowebs') j.items = j.items.filter(i => i.project !== 'acme-web');
      // A second card with option buttons, under the first: where the second tap of a double tap lands.
      if (mode === 'two') { const d = j.items.find(i => i.options && i.plain); j.items.splice(j.items.indexOf(d) + 1, 0, { ...d, project: 'acme-mobile', id: '31' }); }
      // A question long enough to wrap several times in the Reply window.
      if (mode === 'long') for (const i of j.items) if (i.project === 'toolbox') i.text = 'Should the weekly report keep the old column order, or the one the finance sheet uses, given that two exports already downstream read the columns by position and would need changing on the same day as this one?';
      if (mode === 'held') j.items.push({ project: 'acme-api', session: 'cache-keys', id: 'held', state: 'held', text: "cache-keys's input box has unsent text", since_ago: 60 });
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
    if (u.includes('/fixtures/logins.json') && /^disk/.test(q.get('logins') || '')) return Promise.resolve(sent({ items: [], accounts: 1, hosts: q.get('logins') === 'disk2' ? 2 : 1,
      disk: ${JSON.stringify(DISK)}.slice(0, q.get('logins') === 'disk2' ? 2 : 1) }));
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
  // A page that never came is said by the next red row (never(), below), and only there: a wait may
  // run out on a green run, and the row after it says what was found.
  const waited = [];
  const is = (name, want, got) => {
    const w = JSON.stringify(want), g = JSON.stringify(got);
    rows.push(name + US + w + US + g + (w !== g && waited.length ? ` (${waited.join('; ')})`.replace(/[\x00-\x1f]+/g, ' ') : ''));
    waited.length = 0;
  };
  let b = null;
  try {
    b = await wholeApp(launch({ width: 1280, height: 800, scale: 1, mobile: false,
      args: ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'] }));
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { process.stdout.write('no chrome\n'); process.exit(0); }
    throw e;
  }
  try {
  // Past the app's own service worker: one that does not answer for the script leaves a page with
  // nothing on it.
  await bypassWorker(b);
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
  // What this load asked for and has not had, and what its console said, for never().
  const out = new Map(), errors = [];
  b.onEvent((m, p) => {
    if (m === 'Network.requestWillBeSent') out.set(p.requestId, p.request.url.replace(srv.base, '').split('?')[0]);
    else if (m === 'Network.loadingFinished') out.delete(p.requestId);
    else if (m === 'Network.loadingFailed') { if (out.has(p.requestId) && !p.canceled) errors.push(`${out.get(p.requestId)}: ${p.errorText}`); out.delete(p.requestId); }
    else if (m === 'Log.entryAdded' && p.entry.level === 'error') errors.push(`${p.entry.text} ${(p.entry.url || '').replace(srv.base, '')}`.trim());
    else if (m === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push((p.args || []).map(x => x.value ?? x.description ?? '').join(' '));
    else if (m === 'Runtime.exceptionThrown') {
      const said = ((p.exceptionDetails && (p.exceptionDetails.exception?.description || p.exceptionDetails.text)) || '').split('\n')[0];
      errors.push(said); console.error('page threw:', said);
    }
  });
  const ev = (fn, ...a) => b.evaluate(fn, ...a);
  async function until(cond, ms = 8000) {
    const t0 = Date.now();
    let v = await cond();
    while (!v && Date.now() - t0 < ms) { await sleep(80); v = await cond(); }
    return v;
  }
  // WHAT THERE WAS INSTEAD, for a page that never came. A page that drew nothing, one still waiting for
  // an answer and one with nothing to show all read as no chips and no cards, and that is all the row
  // said when it went red once on a Linux runner: the address, what is drawn, what it still waits for
  // and what its console said are what tell them apart.
  const never = async (what) => {
    const page = await ev(() => ({ at: location.pathname + location.search + location.hash,
      drawn: document.querySelector('.app .main') ? 'the app' : document.getElementById('app')?.childElementCount ? 'not the app' : 'nothing',
      says: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) })).catch(e => ({ at: '?', drawn: `no answer: ${e.message}`, says: '' }));
    const saw = ` at ${page.at}; drawn: ${page.drawn}${page.says ? `, "${page.says}"` : ''}; not answered: ${[...new Set(out.values())].slice(0, 5).join(' ') || 'nothing'}; console: ${errors.slice(-3).join(' | ').slice(0, 240) || 'no error'}`;
    waited.push(waited.at(-1)?.endsWith(saw) ? what : what + saw);          // the same page, said once
  };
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
    out.clear(); errors.length = 0; waited.length = 0;
    await b.call('Page.navigate', { url: `${srv.base}/index.html?${query}&n=${++n}${hash}` });
    if (!await enter()) await never('the app was not drawn in 10 s');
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
    if (process.env.STEPS && !new RegExp(process.env.STEPS).test(name)) return;
    try { await fn(); } catch (e) { is(`${name}: ran to the end`, 'yes', String((e && e.message) || e).slice(0, 160)); }
  }
  // An option once it takes an answer: one that has just come up or moved waits (ui.jsx useStill).
  const READY = '.foryou-choices .btn:not([aria-disabled=true])';
  // WHERE A THING STANDS IS MEASURED IN THE PAGE'S OWN LETTERS. The faces come in after the first paint
  // (font-display: swap), and a line set in the stand-in is not as tall: the demo's bar, above everything a page
  // holds room for, moved it all by a pixel on a Linux runner where the row was measured before and after.
  const fontsIn = () => ev(() => document.fonts.ready.then(() => true));
  const to = (h) => ev((x) => { location.hash = x; return null; }, h);
  const settled = async (count) => {
    if (!await until(async () => (await queue()).cards === count)) await never(`${count} cards did not come in 8 s`);
    await sleep(150); return queue();
  };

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
      await until(() => at0('.sk-chips'));
      await fontsIn();
      const row = await at0('.sk-chips'), card = await at0('.extra-grid.sk');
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
    // CLAUDE'S OWN QUESTION BEFORE A NEW GHOST STARTS: put away unanswered, this list is where it is looked for.
    await step(`${at} · Claude's own question`, async () => {
      for (const [lang, W] of [['en', { title: 'Waiting on you', kind: 'Question for you', say: 'Claude asks you something before Amber Otter starts.', since: '9 min ago', no: 'No, exit' }],
        ['es', { title: 'Pendientes', kind: 'Pregunta para ti', say: 'Claude te pregunta algo antes de que Amber Otter empiece.', since: 'hace 9 min', no: 'No, salir' }]]) {
        const n = `${at} · ${lang} · Claude's own question`;
        await open(size, `lang=${lang}&waits=opening&items=none`, '#/ghosts');
        is(`${n} is counted on the way in`, `${W.title}1`, await until(() => ev(() => { const l = document.querySelector('.ghost-roster .ghost-waits-link'); return l?.querySelector('.badge') ? l.textContent.trim() : ''; })));
        await press('.ghost-roster .ghost-waits-link');
        const card = () => ev(() => [...document.querySelectorAll('.ghost-wait')].map(c => [c.dataset.wait, c.querySelector('.pill')?.textContent, c.querySelector('h3')?.textContent, c.querySelector('.ghost-wait-say')?.textContent, c.querySelector('p.muted')?.textContent]));
        await until(async () => (await card()).length);
        is(`${n} is on the list, in the page's words`, [['amber-otter/opening', W.kind, 'Amber Otter', W.say, W.since]], await card());
        await shot(`${at}-pendientes-opening-${lang}`);
        await press('.ghost-waits .ghost-wait', '');
        is(`${n}: a tap opens that ghost with the question itself`, `#/ghosts/amber-otter ${W.no}`, await until(() => ev(() => { const o = document.querySelector('[role=dialog] .ask .opt b'); return o ? `${location.hash} ${o.textContent}` : ''; })));
        await open(size, `lang=${lang}&waits=opening&items=none`, '#/queue');
        const q = await settled(1);
        is(`${n} is in the Queue under Ghosts, and counted once`, ['Ghosts 1', ['amber-otter/opening']], [q.chips.at(-1), q.waits]);
      }
    });
  await step(`${at} · a project's own Queue tab`, async () => {
    // What the bar and the list say. `tabs` as they read, `n` the count alone.
    const page = () => ev(() => {
      const main = document.querySelector('.main'), tab = document.querySelector('.page-tabs .queue-tab');
      return { hash: location.hash, tabs: [...document.querySelectorAll('.page-tabs [role="tab"]')].map(x => x.textContent.replace(/\s+/g, ' ').trim()),
        on: (document.querySelector('.page-tabs [aria-selected="true"]')?.textContent || '').replace(/\s+/g, ' ').trim(),
        n: tab?.querySelector('b')?.textContent || '', cards: document.querySelectorAll('.project-queue .extra-grid > .extra-card').length,
        heads: [...document.querySelectorAll('.project-queue .extra-card h3')].map(x => x.textContent.split(' · ')[0]), text: document.querySelector('.project-queue')?.textContent || '',
        chips: document.querySelectorAll('.page .queue-chips').length, empty: (document.querySelector('.project-queue .empty')?.textContent || '').trim(),
        away: [...document.querySelectorAll('.project-queue .waits-away')].map(x => x.textContent.trim()), err: (document.querySelector('.project-queue .err')?.textContent || '').trim(),
        sideways: document.documentElement.scrollWidth > innerWidth || !!main && main.scrollWidth > main.clientWidth };
    });
    const shows = async (n) => { await until(async () => { const p = await page(); return p.cards === n && p.n === (n ? String(n) : ''); }); await sleep(150); return page(); };
    const kept = () => ev(() => localStorage.getItem('gf.queue.filter'));
    const chip = async (name) => (await queue()).chips.find(c => c.startsWith(`${name} `)) || '(no chip)';
    // Four projects of other names, one of this name in another profile, a sign-in: all in one Queue.
    await open(size, 'lang=en&items=many&logins=1&paired=online', '#/queue');
    await until(async () => (await queue()).chips.length > 8);
    await press('.queue-chips button', 'toolbox · work');
    const chose = await kept(), webChip = await until(async () => (await chip('acme-web')).startsWith('acme-web 4') && chip('acme-web')) || await chip('acme-web');
    await to('#/p/acme-web');
    is(`${at} · tab · beside Sessions, with what waits in this project counted on it`, ['Sessions', 'Queue 4'], await until(async () => { const p = await page(); return p.n && p.tabs; }) || (await page()).tabs);
    await press('.page-tabs .queue-tab');
    const web = await shows(4);
    // Every count in this step was right while the number was drawn on top of the word: where it stands is
    // a question of its own.
    is(`${at} · tab · ...the number after its word, on its line, inside the tab`, 'after, level, inside', await ev(() => {
      const tab = document.querySelector('.queue-tab'), g = document.createRange(); g.selectNode(tab.firstChild);
      const word = g.getBoundingClientRect(), n = tab.querySelector('b'); g.selectNodeContents(n);
      const num = g.getBoundingClientRect(), gap = num.left - word.right, mid = (r) => (r.top + r.bottom) / 2;
      return [gap >= 2 && gap <= 8 ? 'after' : `${Math.round(gap)} px from it`, Math.abs(mid(num) - mid(word)) <= 2 ? 'level' : 'off its line', num.right <= tab.getBoundingClientRect().right ? 'inside' : 'past it'].join(', ');
    }));
    is(`${at} · tab · it opens the project's own cards, and no other project's`, '#/p/acme-web/queue / Queue 4 / 4 / acme-web', `${web.hash} / ${web.on} / ${web.cards} / ${[...new Set(web.heads.filter(h => h !== 'Claude account sign-in'))].join()}`);
    is(`${at} · tab · ...its count is its chip's on the Queue, and its cards'`, webChip, `acme-web ${web.n}`);
    is(`${at} · tab · ...with no chips to choose a project by`, 0, web.chips);
    is(`${at} · tab · ...and nothing scrolls the page sideways`, false, web.sideways);
    await to('#/p/toolbox/queue');
    const tool = await shows(1);
    is(`${at} · tab · one name in another profile is another project: its item is not here`, 'Queue 1 / 1 / true false', `${tool.on} / ${tool.cards} / ${/kpi-report/.test(tool.text)} ${/colour of the status line/.test(tool.text)}`);
    await to('#/p/billing-svc%40vm/queue');
    const vm = await shows(1);
    is(`${at} · tab · a paired machine's project has its own queue, and not this machine's of that name`, 'Queue 1 / 1 / true', `${vm.on} / ${vm.cards} / ${vm.text.includes('vm')}`);
    await shot(`${at}-project-queue-paired-en`);
    await to('#/queue');
    is(`${at} · tab · the Queue is still on the project it was left on`, `${chose} / toolbox · work 1`, await until(async () => (await queue()).on !== '' && `${await kept()} / ${(await queue()).on}`));

    // ANSWERED IN ONE, GONE FROM BOTH, with every read after the answer held back: what the other
    // screen draws first is the read kept from before it.
    const option = () => until(() => press(READY));
    const heldBack = () => ev(() => { window.__go = 0; window.__hold = 1; return null; });
    await open(size, 'lang=en', '#/p/acme-api/queue');
    is(`${at} · tab · a decision's card is whole here, its options buttons`, '1 2', await shows(1).then(async p => `${p.cards} ${await ev(() => document.querySelectorAll('.project-queue .foryou-choices .btn').length)}`));
    await to('#/queue'); await settled(11);
    await to('#/p/acme-api/queue'); await shows(1);
    await shot(`${at}-project-queue-decision-en`);
    await heldBack(); await option();
    const after = await shows(0);
    is(`${at} · tab · one tap answers it, and it leaves the tab and the count`, 'Queue / 0 / Nothing in this project is waiting on you', `${after.on} / ${after.cards} / ${after.empty}`);
    await to('#/queue');
    const left = await settled(10);
    is(`${at} · tab · ...and the Queue, before any new read is in`, 'All 10 / 10 / (no chip)', `${left.on} / ${left.cards} / ${await chip('acme-api')}`);
    await open(size, 'lang=en', '#/p/acme-api'); await until(async () => (await page()).n === '1');
    await to('#/queue'); await settled(11); await heldBack(); await option(); await settled(10);
    await to('#/p/acme-api/queue');
    // Its list is drawn (a card or the line that says there is none): a skeleton has no cards either.
    await until(async () => { const p = await page(); return p.hash === '#/p/acme-api/queue' && (p.cards || p.empty); }); await sleep(300);
    is(`${at} · tab · ...and one answered on the Queue is out of its project's tab`, 'Queue / 0 / Nothing in this project is waiting on you', await page().then(p => `${p.on} / ${p.cards} / ${p.empty}`));

    // THE ADDRESS: a reload stays, back leaves for the sessions, and a session opened from a card comes back.
    await open(size, 'lang=en&items=held', '#/p/acme-api'); await until(async () => (await page()).n === '2');
    await press('.page-tabs .queue-tab'); await shows(2);
    await press('.project-queue .extra-card .btn', 'Open the input box');
    is(`${at} · tab · a card opens its session`, '#/p/acme-api/s/cache-keys', await until(() => ev(() => location.hash.includes('/s/') && !!document.querySelector('.session .back-link') && location.hash)));
    await press('.session .back-link');
    is(`${at} · tab · ...and back is the tab, with its cards`, '#/p/acme-api/queue 2', await shows(2).then(p => `${p.hash} ${p.cards}`));
    await ev(() => { history.back(); return null; });
    is(`${at} · tab · ...and back again its sessions`, '#/p/acme-api Sessions', await until(async () => { const p = await page(); return p.on === 'Sessions' && `${p.hash} ${p.on}`; }));
    await press('.page-tabs .queue-tab'); await shows(2);
    await b.call('Page.reload'); await sleep(300); await enter();
    is(`${at} · tab · a reload stays on it`, '#/p/acme-api/queue Queue 2', await shows(2).then(p => `${p.hash} ${p.on}`));

    // WHILE IT WAITS nothing it will move: the tab as wide with its count as without, the first card where
    // its skeleton stood.
    await open(size, 'lang=en&hold=1', '#/p/acme-web/queue');
    const box = (sel) => ev((s) => { const x = document.querySelector(s); if (!x) return null; const r = x.getBoundingClientRect(); return [r.left, r.width, r.top].map(Math.round); }, sel);
    await until(() => box('.project-queue .extra-grid.sk')); await fontsIn(); await sleep(300);
    const tab0 = await box('.queue-tab'), card0 = await box('.project-queue .extra-grid.sk'), none = await page();
    is(`${at} · tab · while it waits it neither counts nor says that nothing waits`, 'Queue / ', `${none.on} / ${none.empty}`);
    await shot(`${at}-project-queue-waiting-en`);
    await ev(() => { window.__go = 1; return null; }); await shows(3);
    is(`${at} · tab · a count that arrives late moves nothing beside it`, tab0, await box('.queue-tab'));
    is(`${at} · tab · ...and the first card lands where its skeleton stood`, card0 && card0[2], ((await box('.project-queue .extra-grid > .extra-card')) || [])[2]);

    // NOTHING, NOBODY ANSWERING, AND A READ THAT FAILED are three different things to be told.
    await open(size, 'lang=en&items=none', '#/p/acme-web/queue');
    await until(async () => (await page()).empty);
    is(`${at} · tab · with nothing waiting it says so, and carries no number`, ['Sessions', 'Queue', 'Nothing in this project is waiting on you'], await page().then(p => [...p.tabs, p.empty]));
    await open(size, 'lang=en&paired=offline', '#/p/billing-svc%40vm/queue');
    await until(async () => (await page()).away.length);
    is(`${at} · tab · on a machine that did not answer it names the machine, and not that nothing waits`, 'vm is not answering, so what waits on you there is not on this list. Last seen 3 h ago. / ', await page().then(p => `${p.away.join()} / ${p.empty}`));
    await open(size, 'lang=en&items=broken', '#/p/acme-web/queue');
    await until(async () => (await page()).err);
    is(`${at} · tab · a read that failed is said, and not that nothing waits`, 'true / ', await page().then(p => `${p.err.length > 0} / ${p.empty}`));
    await open(size, 'lang=en', '#/p/ghosts/queue');
    is(`${at} · tab · the ghosts' own project has what the ghosts wait for`, 'Queue 6 / 6', await shows(6).then(p => `${p.on} / ${p.cards}`));

    // With that read failed nobody knows what they wait for, and only their own page has to say so.
    const unread = async (h) => { await open(size, 'lang=en&ghosts=broken', h); await until(async () => { const p = await page(); return p.away.length || p.empty; }); await sleep(300); const p = await page(); return `${p.away.join()} / ${p.empty}`; };
    is(`${at} · tab · ...and when the ghosts could not be read it says that, not that nothing waits`, 'The ghosts could not be read, so what they need from you is not on this list. / ', await unread('#/p/ghosts/queue'));
    is(`${at} · tab · ...which is nothing to another project's page`, ' / Nothing in this project is waiting on you', await unread('#/p/scratch/queue'));

    // FOUR TABS ON THE NARROWEST PHONES. The demo has no shell, so Terminal and Editor are put beside the
    // other two as terminal.jsx draws them, under the page's own CSS, with the widest count there is.
    if (at === 'phone') for (const lang of ['en', 'es']) for (const w of [390, 360]) {
      await open({ ...size, w }, `lang=${lang}`, '#/p/acme-web/queue'); await shows(3);
      const fit = await ev(async (l) => {
        const words = (await import(`${location.origin}/ui/words/${l}.js`)).default, bar = document.querySelector('.page-tabs');
        for (const k of ['term', 'edit']) { const a = document.createElement('a'); a.setAttribute('role', 'tab'); a.className = 'tool-tab'; a.textContent = words[`term.tab.${k}`]; bar.append(a); }
        bar.querySelector('.queue-tab b').textContent = '99+';
        await new Promise(r => requestAnimationFrame(r));
        const tabs = [...bar.children], wide = (x) => { const g = document.createRange(); g.selectNodeContents(x); return g.getBoundingClientRect(); };
        const gap = Math.round(wide(tabs[2]).left - bar.querySelector('.queue-tab b').getBoundingClientRect().right);
        return `${tabs.length} tabs, ${new Set(tabs.map(x => Math.round(x.getBoundingClientRect().top))).size} row, ${bar.scrollWidth > bar.clientWidth ? 'scrolls' : 'fits'}, page ${document.documentElement.scrollWidth > innerWidth ? 'moves' : 'still'}, count ${gap >= 4 ? 'clear of' : 'on'} the next word`;
      }, lang);
      is(`${w} · tab · ${lang} · four tabs in one row that fits, 99+ and all`, '4 tabs, 1 row, fits, page still, count clear of the next word', fit);
      await shot(`phone-${w}-project-tabs-four-${lang}`);
    }
    // The states for a look, at the widths the owner has: a phone's and a wide desk's.
    if (SHOTS) for (const lang of ['en', 'es']) {
      const s = at === 'phone' ? size : { ...size, w: 1440, h: 900 };
      await open(s, `lang=${lang}&logins=1`, '#/p/acme-web/queue'); await shows(4); await shot(`${s.w}-project-queue-items-${lang}`);
      await open(s, `lang=${lang}`, '#/p/acme-api'); await until(async () => (await page()).n); await sleep(400); await shot(`${s.w}-project-sessions-${lang}`);
      await open(s, `lang=${lang}&items=none`, '#/p/acme-web/queue'); await until(async () => (await page()).empty); await shot(`${s.w}-project-queue-empty-${lang}`);
    }
  });
  // THE REPLY WINDOW has no padding of its own: its body and its footer give it. Everything in it stands at
  // least as far from the window's edges as the header keeps its X from the right one.
  const TYPED = '  Keep the old order for now.\n';
  const dialog = () => ev(() => { const m = document.querySelector('[role="dialog"]'); return m ? { typed: m.querySelector('textarea')?.value, err: m.querySelector('.err')?.textContent || '' } : null; });
  const store = (k, v) => ev((key, val) => { if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, val); return null; }, k, v);
  const openReply = async (project) => {
    await ev((p) => { [...document.querySelectorAll('.foryou-card')].find(c => c.querySelector('h3').textContent.startsWith(p)).querySelector('.foryou-actions .btn:last-child').click(); return null; }, project);
    await until(() => ev(() => !!document.querySelector('[role="dialog"] textarea')));
  };
  const write = async (text) => {
    await ev((v) => { const x = document.querySelector('[role="dialog"] textarea'); x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); return null; }, text);
    await until(() => ev(() => !document.querySelector('[role="dialog"] .btn').disabled));
  };
  const pressSend = (times = 1) => ev((n) => { const x = document.querySelector('[role="dialog"] .btn'); for (let i = 0; i < n; i++) x.click(); return null; }, times);
  const toasts = () => ev(() => [...document.querySelectorAll('.toast')].map(x => x.textContent).join(' | '));
  // Oldest first: the log is written when a call has been answered.
  const calls = () => ev(async () => (await import(`${location.origin}/api.js`)).auditLog().map(r => r.tool === 'fleet_send' ? `send ${r.args.project}` : `${r.args.verb} ${r.args.project}`).reverse().join(', '));
  const has = (project) => ev((p) => [...document.querySelectorAll('.foryou-card')].some(c => c.querySelector('h3').textContent.startsWith(p)), project);
  await step(`${at} · the Reply window`, async () => {
    const box = () => ev(() => {
      const m = document.querySelector('[role="dialog"]'), head = getComputedStyle(m.querySelector('header'));
      const inset = parseFloat(head.paddingRight), edge = m.clientLeft, r = m.getBoundingClientRect();
      m.scrollTop = m.scrollHeight;
      const parts = [...m.querySelectorAll('p, .field > span, textarea, .btn')], seen = parts.map(x => [x, x.getBoundingClientRect()]);
      const name = (x) => x.classList.contains('btn') ? 'Send' : x.classList.contains('err') ? 'error' : x.classList.contains('muted') ? 'hint' : x.tagName === 'P' ? 'question' : x.tagName.toLowerCase();
      const near = seen.flatMap(([x, q]) => [['left', q.left - r.left - edge], ['right', r.right - edge - q.right], ['bottom', r.bottom - edge - q.bottom]]
        .filter(([, d]) => d < inset - .5).map(([side, d]) => `${name(x)} ${side} ${Math.round(d)}`));
      // One column, nothing inset twice, and no block touching the one above it.
      const lefts = new Set(seen.filter(([x]) => !x.classList.contains('btn')).map(([, q]) => Math.round(q.left)));
      const rights = new Set(seen.filter(([x]) => x.matches('textarea, .btn')).map(([, q]) => Math.round(q.right)));
      const stack = seen.filter(([x]) => x.matches('p, textarea, .btn'));
      const gaps = stack.slice(1).map(([x, q], i) => [name(x), Math.round(q.top - stack[i][1].bottom)]);
      return { parts: parts.map(name).join(), near: near.join(', '), columns: `${lefts.size} ${rights.size}`, tight: gaps.filter(([, g]) => g < 6).map(([n, g]) => `${n} ${g}`).join(', '),
        sideways: m.scrollWidth > m.clientWidth };
    });
    await open(size, 'lang=en&items=long', '#/queue');
    await settled(11);
    await store('gf.fixture.shipped', 'master');
    await openReply('toolbox');
    await sleep(300);
    const empty = await box();
    is(`${at} · reply · the window holds the question, the hint, the field and Send`, 'question,hint,span,textarea,Send', empty.parts);
    is(`${at} · reply · none of them closer to its edges than the header's own inset`, '', empty.near);
    is(`${at} · reply · ...in one column, inset once, Send ending where the field does`, '1 1', empty.columns);
    is(`${at} · reply · ...none touching the one above it, and nothing sideways`, ' false', `${empty.tight} ${empty.sideways}`);
    await shot(`${at}-reply-long-dark`);
    await write('Keep the old order for now.');
    await pressSend();
    await until(() => has('toolbox'));
    await openReply('toolbox');
    await sleep(300);
    const failed = await box();
    is(`${at} · reply · reopened after a refusal, it says why`, 'question,hint,span,textarea,error,Send', failed.parts);
    is(`${at} · reply · ...the error inset and apart like the rest`, ' | 1 1 |  false', `${failed.near} | ${failed.columns} | ${failed.tight} ${failed.sideways}`);
    await shot(`${at}-reply-error-dark`);
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
    await shot(`${at}-reply-error-system-light`);
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  });
  // AN ANSWER WAITS FOR NOTHING. The fixture answers late (`delay`), refuses (`shipped`) or says nothing (`lost`).
  await step(`${at} · an answer sent late`, async () => {
    await open(size, 'lang=en', '#/queue');
    await settled(11);
    await store('gf.fixture.delay', '7000');
    await openReply('toolbox'); await write(TYPED);
    await pressSend(2);
    await sleep(300);
    is(`${at} · send · the window closes before the server answers`, 'null / ""', `${JSON.stringify(await dialog())} / ${JSON.stringify(await calls())}`);
    is(`${at} · send · ...the card and its count gone meanwhile`, 'false All 10', `${await has('toolbox')} ${(await queue()).chips[0]}`);
    is(`${at} · send · ...and a toast says it is on its way`, true, (await toasts()).includes('Sending your answer'));
    await shot(`${at}-reply-sending`);
    // Past the minute an answered item is remembered, and past a poll: still on its way, still gone.
    await ev(() => { const real = Date.now; window.__real = real; Date.now = () => real() + 120000; return null; });
    await sleep(5500);
    is(`${at} · send · ...through a poll, however long it takes`, 'false All 10', `${await has('toolbox')} ${(await queue()).chips[0]}`);
    await until(async () => (await calls()).includes('answer'), 10000);
    await ev(() => { Date.now = window.__real; return null; });
    is(`${at} · send · a double tap sends once, the message before the ledger`, 'send toolbox, answer toolbox', await calls());
  });
  await step(`${at} · two in flight`, async () => {
    await open(size, 'lang=en', '#/queue');
    await settled(11);
    await store('gf.fixture.delay', '4000');
    await openReply('toolbox'); await write('yes'); await pressSend();
    await until(() => press(READY));
    await sleep(200);
    is(`${at} · send · a second item is answered while the first is on its way`, 'All 9', (await queue()).chips[0]);
    await to('#/p/toolbox/queue');
    await until(() => ev(() => !!document.querySelector('.project-queue .empty, .project-queue .foryou-card')));
    is(`${at} · send · ...and the project's own tab does not offer it again`, false, await has('toolbox'));
    await until(async () => (await calls()).split(', ').length === 4, 15000);
    is(`${at} · send · ...both arriving`, ['send acme-api', 'send toolbox', 'answer acme-api', 'answer toolbox'].sort(), (await calls()).split(', ').sort());
  });
  await step(`${at} · a refusal after leaving`, async () => {
    await open(size, 'lang=en', '#/queue');
    await settled(11);
    await store('gf.fixture.delay', '2000'); await store('gf.fixture.shipped', 'master');
    await openReply('toolbox'); await write(TYPED); await pressSend();
    await to('#/');
    await until(async () => (await toasts()).includes('Could not send'), 10000);
    is(`${at} · send · a refusal is said, on whatever screen the person is by then`, true, (await toasts()).includes('Could not send the answer: fleet-send:'));
    await to('#/queue');
    await settled(11);
    is(`${at} · send · ...the card is back`, 'true All 11', `${await has('toolbox')} ${(await queue()).chips[0]}`);
    await openReply('toolbox');
    is(`${at} · send · ...with exactly what was typed, and the reason`, `${JSON.stringify(TYPED)} true`, await dialog().then(d => `${JSON.stringify(d.typed)} ${d.err.includes('Could not send')}`));
    is(`${at} · send · ...and it was not sent again by itself`, 'send toolbox', await calls());
  });
  await step(`${at} · an answer never confirmed`, async () => {
    await open(size, 'lang=en', '#/queue');
    await settled(11);
    await store('gf.fixture.lost', 'master');
    await openReply('toolbox'); await write('yes'); await pressSend();
    await until(async () => (await toasts()).includes('Could not confirm'));
    await settled(11);
    await openReply('toolbox');
    is(`${at} · send · with no answer it says it could not be confirmed, not that it failed`, 'true false', await dialog().then(d => `${d.err.startsWith('Could not confirm')} ${d.err.includes('Could not send')}`));
  });
  await step(`${at} · a double tap on an option`, async () => {
    await open(size, 'lang=en&items=two', '#/queue');
    await settled(12);
    await store('gf.fixture.delay', '1000');
    // The second lands on whatever option is there by then.
    await until(() => ev((s) => !!document.querySelector(s), READY));
    await ev(async () => { const tap = () => document.querySelector('.foryou-choices .btn')?.click(); tap(); await new Promise(r => setTimeout(r, 60)); tap(); return null; });
    await until(async () => (await calls()).includes('answer'));
    is(`${at} · send · ...the card under it keeping its buttons`, true, await has('acme-mobile'));
    await sleep(1300);
    is(`${at} · send · a double tap on an option answers once`, 'send acme-api, answer acme-api', await calls());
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
      // Where they are drawn, not where they are in the markup: every name of a group above its first step.
      order: [...c.querySelectorAll('.org-group')].map(g => { const at = (s) => [...g.querySelectorAll(s)].map(x => x.getBoundingClientRect()), names = at('a'), steps = at('.org-steps li');
        return names.length && steps.length && Math.max(...names.map(r => r.bottom)) <= Math.min(...steps.map(r => r.top)) ? 'names, steps' : 'mixed'; }),
      lines: [...c.querySelectorAll('.org-group')].map(g => [g, ...g.querySelectorAll('li')].map(x => parseFloat(getComputedStyle(x).borderTopWidth) > 0 ? '1' : '0').join('')),
      keys: c.querySelectorAll('button, input').length, low: Math.min(...[...c.querySelectorAll('a')].map(a => a.offsetHeight)), wide: c.scrollWidth > c.clientWidth })));
    await open(wide, 'lang=en&logins=org', '#/queue');
    const q = await settled(12), [c, ...more] = await card();
    is(`${at} · three stopped sessions of one profile are one card, counted under each project`, ['All 12', 'acme-api 2', 'acme-web 4', 'toolbox 1', 'Ghosts 6'], q.chips);
    is(`${at} · ...one card, and how many`, '0 / 3 sessions are stopped', `${more.length} / ${c.title}`);
    is(`${at} · ...what to pick, once per direction, in the dialog's own words`, [[ACME, SPARE], [SPARE, ACME]].map(([a, b]) =>
      [`Move to “Continue, and don't ask again for ${a} → ${b}” and press Enter.`, 'On the next screen, move to “Continue” and press Enter.']), c.groups.map(g => g.steps));
    is(`${at} · ...each session a way to it, under its own direction`, [['#/p/acme-web/s/api-2', '#/p/acme-web/s/docs-pass'], ['#/p/acme-api/s/api-fix']], c.groups.map(g => g.to));
    is(`${at} · ...in each group its names first and its steps under them, so no name is over another group's steps`, ['names, steps', 'names, steps'], c.order);
    is(`${at} · ...a line between the groups, and none between the names of one`, ['00000', '1000'], c.lines);
    is(`${at} · ...with nothing on it that answers the dialog, a thumb's row each, and nothing past its edge`, '0 / true / false / false', `${c.keys} / ${c.low >= 44} / ${c.wide} / ${q.sideways}`);
    await shot(`${at}-org-en`);
    await press('.queue-chips button', 'acme-web'); await settled(4);
    is(`${at} · ...under one project, that project's sessions only`, [['#/p/acme-web/s/api-2', '#/p/acme-web/s/docs-pass']], await card().then(x => x[0].groups.map(g => g.to)));
    await open(wide, 'lang=en&logins=org2', '#/queue'); await settled(12);
    is(`${at} · no such row on the pane: the Copy row; the second screen: Continue; not read: said`, [`Move to “Copy to ${SPARE} and continue” and press Enter.`,
      'It is already on the second screen: move to “Continue” and press Enter.', 'Its rows could not be read from here. Read them there before you press anything.'],
      await card().then(x => x[0].groups.flatMap(g => g.steps)));
    is(`${at} · ...each under its own session's name, a line between`, 'names, steps | names, steps | names, steps / 000 100 100', await card().then(x => `${x[0].order.join(' | ')} / ${x[0].lines.join(' ')}`));
    is(`${at} · ...and "don't ask again" is explained only where a session has that row`, 'true / false', `${c.remembers} / ${await card().then(x => x[0].remembers)}`);
    await shot(`${at}-org-rows-en`);
    const ask = () => until(() => ev(() => { const a = document.querySelector('.ask .org-steps')?.closest('.ask'); return a && `${a.querySelectorAll('button, input').length} / ${a.querySelector('.org-steps li').textContent}`; }));
    await open(wide, 'lang=en&logins=org', '#/p/acme-api/s/api-fix');
    is(`${at} · the session's own prompt says the same, with nothing to tap`, `0 / Move to “Continue, and don't ask again for ${SPARE} → ${ACME}” and press Enter.`, await ask());
    await shot(`${at}-org-session-en`);
    // ON A PROJECT'S OWN PAGE, in its Queue tab, and on the page of the sign-ins.
    const tab = (n) => until(() => ev((c) => {
      const box = document.querySelector('.project-queue'), b = document.querySelector('.page-tabs .queue-tab b')?.textContent || '';
      const cards = box ? box.querySelectorAll('.extra-grid > .extra-card').length : -1;
      return cards === c && b === String(c) && { n: b, cards, org: [...box.querySelectorAll('.org-stopped')].map(o => [...o.querySelectorAll('a')].map(a => a.textContent.trim().split(' ')[0]).join(' ')),
        empty: box.querySelectorAll('.empty').length, wide: document.documentElement.scrollWidth > innerWidth };
    }, n)).then(async t => t || { n: await ev(() => document.querySelector('.page-tabs')?.textContent || 'no tabs'), org: [] });
    const said = (t) => `${t.n} / ${t.org.join(' | ')} / ${t.empty} / ${t.wide}`;
    await open(wide, 'lang=en&logins=org', '#/p/acme-web/queue');
    is(`${at} · a project's Queue tab: one card with its sessions alone, one more in its count, which is its chip's`, '4 / api-2 docs-pass / 0 / false', said(await tab(4)));
    await shot(`${at}-org-project-en`);
    await open(wide, 'lang=en&logins=org', '#/p/acme-api/queue');
    is(`${at} · ...the other project's tab has the other direction's`, '2 / api-fix / 0 / false', said(await tab(2)));
    await open(wide, 'lang=en&logins=org', '#/p/toolbox/queue');
    is(`${at} · ...and a project with none stopped has no such card`, '1 /  / 0 / false', said(await tab(1)));
    await open(wide, 'lang=en&logins=org&items=none', '#/p/acme-web/queue');
    is(`${at} · ...with nothing else waiting it is still counted, and nothing says that nothing waits`, '1 / api-2 docs-pass / 0 / false', said(await tab(1)));
    const signs = async () => { await until(async () => (await card()).length); await sleep(150); const [x, ...rest] = await card(); return `${rest.length} / ${x?.title} / ${x?.groups.length} / ${x?.keys} / ${x?.wide} / ${await ev(() => document.querySelectorAll('.page .empty').length)}`; };
    await open(wide, 'lang=en&logins=org', '#/sign-ins');
    is(`${at} · the sign-ins page has the card whole, and does not say there is none`, '0 / 3 sessions are stopped / 2 / 0 / false / 0', await signs());
    await shot(`${at}-org-signins-en`);
    if (!SHOTS) return;
    await open(wide, 'lang=es&logins=org', '#/p/acme-web/queue'); await tab(4); await shot(`${at}-org-project-es`);
    await open(wide, 'lang=es&logins=org', '#/sign-ins'); await signs(); await shot(`${at}-org-signins-es`);
    await open(wide, 'lang=es&logins=org', '#/queue'); await settled(12); await shot(`${at}-org-es`);
    await open(wide, 'lang=es&logins=org2', '#/queue'); await settled(12); await shot(`${at}-org-rows-es`);
    await open(wide, 'lang=es&logins=org', '#/p/acme-api/s/api-fix'); await ask(); await shot(`${at}-org-session-es`);
  });
  // ANY NUMBER MAY WAIT (lib/ghosts.mjs holdOrOnce): what the owner has open is on every screen that says
  // what waits, whole, and the ghost can still be written to with all of it open.
  await step(`${at} · twelve waiting`, async () => {
    const wide = size.touch ? size : { w: 1440, h: 900, touch: false };
    const TW = TWELVE.map((_, i) => `steady-heron/hold-w${i + 1}`);
    for (const lang of ['en', 'es']) {
      await open(wide, `lang=${lang}&waits=12&items=none`, '#/queue');
      const q = await settled(12);
      is(`${at} · ${lang} · twelve · the Queue has all twelve, the longest wait first, and counts them`, ['Ghosts 12', TW, false], [q.chips.at(-1), q.waits, q.sideways]);
      await shot(`${at}-twelve-queue-${lang}`);
      await open(wide, `lang=${lang}&waits=12&items=none`, '#/ghosts/_waiting');
      const list = () => ev(() => ({ waits: [...document.querySelectorAll('.ghost-waits .ghost-wait')].map(c => c.dataset.wait), last: (() => { const x = [...document.querySelectorAll('.ghost-waits .ghost-wait')].at(-1); if (!x) return null; x.scrollIntoView({ block: 'end' }); const r = x.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; })(),
        cut: [...document.querySelectorAll('.ghost-waits .ghost-wait')].filter(x => x.scrollWidth > x.clientWidth + 1).length, sideways: document.documentElement.scrollWidth > innerWidth }));
      await until(async () => (await list()).waits.length === 12);
      await ev(() => { document.querySelector('.ghost-waits .ghost-wait')?.scrollIntoView({ block: 'center' }); return null; });
      await shot(`${at}-twelve-waiting-${lang}`);
      is(`${at} · ${lang} · twelve · Waiting on you has the same twelve, its last one reached by scrolling, none cut or wider than its card`, [TW, true, 0, false], await list().then(l => [l.waits, l.last, l.cut, l.sideways]));
      await open(wide, `lang=${lang}&waits=12&items=none`, '#/ghosts/steady-heron');
      const chat = () => ev(() => {
        const box = document.querySelector('.ghost-pane .chat'), cards = box ? [...box.querySelectorAll(':scope > [data-k^="hold-w"]')] : [], w = document.querySelector('.ghost-pane textarea'), r = w?.getBoundingClientRect();
        return { cards: cards.map(c => c.dataset.k), open: cards.map(c => c.querySelectorAll('.ghost-hold-answers button:not(:disabled)').length), write: !!w && !w.disabled && r.top > 0 && r.bottom <= innerHeight, sideways: !!box && box.scrollWidth > box.clientWidth };
      });
      await until(async () => (await chat()).cards.length === 12);
      await sleep(200); await shot(`${at}-twelve-chat-${lang}`);
      is(`${at} · ${lang} · twelve · its chat has all twelve, each still asking, with no Always for what pays, and the box to write to it is there and open`, [TW.map(k => k.split('/')[1]), TWELVE.map(a => (a.reasons.some(r => r === 'pay' || r === 'money') ? 2 : 3)), true, false], await chat().then(c => [c.cards, c.open, c.write, c.sideways]));
    }
  });
  await step(`${at} · a disk filling up`, async () => {
    const card = () => ev(() => [...document.querySelectorAll('.disk-low')].map(c => ({
      title: c.querySelector('h3').textContent.replace(/\u00a0/g, ' '),
      rows: [...c.querySelectorAll('.disk-list li')].map(l => [l.querySelector('b').textContent, l.querySelector('small').textContent, l.querySelector('.disk-size').textContent.replace(/\u00a0/g, ' ')].join(' | ')),
      said: [...c.querySelectorAll(':scope > p')].map(p => p.textContent), to: [...c.querySelectorAll('a')].map(a => a.getAttribute('href')), buttons: c.querySelectorAll('button, input').length,
      right: new Set([...c.querySelectorAll('.disk-size')].map(x => Math.round(x.getBoundingClientRect().right))).size, tall: Math.min(...[...c.querySelectorAll('a')].map(a => a.offsetHeight)),
      wide: c.scrollWidth > c.clientWidth || [...c.querySelectorAll('*')].some(x => x.getBoundingClientRect().right > c.getBoundingClientRect().right + 1), first: !!c.parentElement && c.parentElement.firstElementChild === c })));
    await open(size, 'lang=en&logins=disk', '#/queue');
    const q = await settled(12), [c, ...more] = await card();
    is(`${at} · a disk filling up is one card, first in All and in its count, and on no project's chip`, ['0 true', 'All 12', 'acme-api 1', 'acme-web 3', 'toolbox 1', 'Ghosts 6'], [`${more.length} ${c.first}`, ...q.chips]);
    is(`${at} · ...what is free, and that nothing was removed`, ['The disk is filling up: 7.4 GB free', true], [c.title, c.said.some(s => s.endsWith('Nothing has been removed.'))]);
    is(`${at} · ...what could go, each with its size, why, or that it was not measured`, ['fix-csv | acme-api · PR #77 merged | 3.1 GB', 'fix-csv | acme-api · containers: 2, volumes: 1 · PR #77 merged | 1.8 GB',
      'nav-menu-with-a-long-name-of-its-own | acme-web · PR #41 closed | 812 MB', 'spike | toolbox · nothing of its own in it | under 1 MB', 'old-nav | acme-web · pushed, not merged | not measured'], c.rows);
    is(`${at} · ...how many more, and the lead that has the list, with the way to it and nothing that removes`, [true, true, ['#/p/acme-api/s/master'], 0],
      [c.said.includes('and 7 more'), c.said.includes('The lead of acme-api has this list. Tell it which ones to remove.'), c.to, c.buttons]);
    is(`${at} · ...the sizes on one edge, nothing past the card's, a full target`, '1 / false / false / true', `${c.right} / ${c.wide} / ${q.sideways} / ${at !== 'phone' || c.tall >= 44}`);
    await shot(`${at}-disk-en`);
    await press('.queue-chips button', 'acme-api'); await settled(1);
    is(`${at} · ...and not under a project's chip`, 0, (await card()).length);
    await open(size, 'lang=en&logins=disk', '#/p/acme-api/queue');
    is(`${at} · ...nor on a project's page, nor the sign-ins page`, '1 / 0 / No sign-in is waiting for you', await until(() => ev(() => document.querySelectorAll('.project-queue .extra-card').length || null))
      .then(async n => { const d = (await card()).length; await open(size, 'lang=en&logins=disk', '#/sign-ins'); return `${n} / ${d + (await card()).length} / ${await until(() => ev(() => document.querySelector('.page .empty, .fleet-extra .empty')?.textContent))}`; }));
    await open(size, 'lang=en&logins=disk2', '#/queue'); await settled(13);
    is(`${at} · with a second machine each card says whose disk, and one with nothing to remove says that`, ['laptop', 'vm', 'No finished work was found that could go.', 0], await card().then(([a, b]) => [a.said[0], b.said[0], b.said.at(-1), b.to.length]));
    await shot(`${at}-disk-two-en`);
    await open(size, 'lang=es&logins=disk', '#/queue'); await settled(12);
    is(`${at} · es · the card`, 'El disco se está llenando: 7,4 GB libres', (await card())[0].title.replace('7.4', '7,4'));
    await shot(`${at}-disk-es`);
    await open(size, 'lang=en&room=0', '#/p/acme-web');
    await until(() => press('button', 'New session')); await until(() => ev(() => !!document.querySelector('.modal-body input')));
    await ev(() => { const i = document.querySelector('.modal-body input'); i.value = 'side-panel'; i.dispatchEvent(new Event('input', { bubbles: true })); return null; });
    await until(() => ev(() => !document.querySelector('.modal-body button[type=submit]').disabled));
    await ev(() => { document.querySelector('.modal-body button[type=submit]').click(); return null; });
    const no = await until(() => ev(() => { const e = document.querySelector('.modal-body .err'); if (!e) return null; e.scrollIntoView({ block: 'center' });
      const m = e.closest('.modal-body'); return { said: e.innerText, wide: e.scrollWidth > e.clientWidth || m.scrollWidth > m.clientWidth }; }));
    is(`${at} · a new session refused for want of room keeps its sheet, and says so on the lines it came on`, ['not enough disk space for a new worktree: 737 MB free, 1.4 GB needed (412 MB of files, plus 1 GB to work in).', 4, false],
      [no?.said.split('\n')[0], no?.said.split('\n').length, no?.wide]);
    await shot(`${at}-spawn-refused-en`);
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
