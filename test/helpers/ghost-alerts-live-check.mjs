#!/usr/bin/env node
// test/helpers/ghost-alerts-live-check.mjs — a ghost's held act or question as an alert of its own on a
// native app (docs/mobile.md §9), through two real paired fleet-serves on throwaway HOMEs. The app is
// subscribed on one ("laptop"); ghosts run on both. The rules themselves are apns-check.mjs's rows:
//
//     node test/helpers/ghost-alerts-live-check.mjs [root]     one "name <US> want <US> got" row each
//
// The servers, the stand-ins and the clock are paired-serves.mjs.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, T, FROM, apple, is, sleep, until, read, put, now, later, desk, host, client, pair, browser, setApple, finish } from './paired-serves.mjs';

const SECRET = 'pay the acme-web invoice';
let seq = 0;
const hold = (h, slug, at = now()) => { const id = (++seq).toString(16).padStart(12, 'a'); h.ghost(slug, m => m.holds.push({ id, at, fp: id, tool: 'Bash', acts: [{ kind: 'shell', label: SECRET }] })); return id; };
const ask = (h, slug, at = now()) => { const id = (++seq).toString(16).padStart(12, 'b'); h.ghost(slug, m => m.asks.push({ id, q: SECRET, at })); return id; };
const close = (h, slug) => h.ghost(slug, m => { for (const x of m.holds) x.state ||= 'no'; for (const x of m.asks) x.answered ||= { kind: 'skip', at: now() }; });

try {
  desk(false);
  const A = await host('laptop'), B = await host('vm');
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) A.ghost(g);
  B.ghost('amber-otter');
  const old = ask(A, 'steady-heron', now() - 3600);
  await Promise.all([A.start(), B.start()]);
  const phone = await client(A, 'phone'), tablet = await client(A, 'tablet'), watch = await pair(A, B);

  // ── what crosses the pairing ──────────────────────────────────────────────
  is('a machine whose ghosts wait for nothing says nothing of them', false, 'ghosts' in await watch());
  const theirs = hold(B, 'amber-otter', now() - 5);
  is('an open request crosses as an id, a name, its kind and when', [{ at: 0, id: theirs, kind: 'hold', slug: 'amber-otter' }],
     (await watch()).ghosts?.map(g => ({ ...Object.fromEntries(Object.entries(g).sort()), at: 0 })));
  is('...to the push watch of a paired machine, and to nobody else that asks', false, 'ghosts' in await watch('phone'));
  put(path.join(B.fleet, 'cf-ghosts.pair'), 'hide\n');
  const kept = await watch();
  is('a machine that keeps its ghosts to itself sends no list, no count and no empty one', [true, false, false], [kept.ok, 'ghosts' in kept, /otter|ghost/i.test(JSON.stringify(kept))]);
  fs.rmSync(path.join(B.fleet, 'cf-ghosts.pair'));
  // The mark a ghost's own hook leaves when its owner writes to it (lib/ghost-watch.mjs).
  ask(B, 'amber-otter', now() - 60); const before = (await watch()).ghosts?.map(g => g.kind);
  const W = await import(pathToFileURL(path.join(ROOT, 'lib', 'ghost-watch.mjs')).href);
  W.markOwner(path.join(B.gh, 'amber-otter'), new Date());
  is('a question he has written after is not waiting any more', [['hold', 'ask'], ['hold']], [before, (await watch()).ghosts?.map(g => g.kind)]);
  close(B, 'amber-otter');
  B.ghost('quiet-tern'); ask(B, 'quiet-tern', now() - 3600);       // and one from before the first look at the vm

  // ── the devices: an app on a phone, and a browser on a desk ───────────────
  await setApple(A);
  const APP = 'a1'.repeat(32);
  const site = await browser('web'), web = site.got;
  await tablet.api(A.base, 'POST', '/api/push/subscribe', site.sub());
  put(FROM, '100.64.0.9');
  is('control: the app is subscribed', 201, (await phone.api(A.base, 'POST', '/api/push/subscribe', { kind: 'apns', token: APP })).status);
  fs.rmSync(FROM);
  await sleep(2500);
  is('a question from before the first look is not news', [0, 0], [apple.pushes.length, web().length]);

  const alerts = () => apple.pushes.map(p => { const b = JSON.parse(p.body); return { ...b.aps, id: b.id, collapse: p.headers['apns-collapse-id'] }; });
  const fresh = async (n, settle = 1300) => { await until(() => apple.pushes.length >= n); await sleep(settle); const a = alerts(); apple.pushes.length = 0; return a; };
  const open = async (id, who = phone) => { const r = await who.api(A.base, 'GET', `/api/push/open?id=${id}`); const { ok, text, ...j } = r.json; return [r.status, j]; };

  // ── one request, one alert ────────────────────────────────────────────────
  const h1 = hold(A, 'swift-wren'), [a1, ...none] = await fresh(1);
  is('a held act is one alert, with the buttons of its kind and a sound', [0, 'n1', 'default', 'A ghost asks before it goes on'], [none.length, a1?.category, a1?.sound, a1?.alert.title]);
  is('...with a place of its own on the lock screen', [true, true], [!!a1?.id && a1.collapse === a1.id, a1?.collapse !== 'attention']);
  is('...that names neither the ghost, nor the request, nor what is asked', [], ['swift-wren', h1, SECRET, 'ghosts'].filter(x => JSON.stringify(a1 || {}).includes(x)));
  is('a tap finds the request', [200, { open: 'hold', ghost: 'swift-wren', id: h1 }], await open(a1?.id));
  is('...for the client it was sent to and no other', 404, (await open(a1?.id, tablet))[0]);
  is('the browser is sent the held act as it always was', [['needs-you', 'swift-wren']], web().map(p => [p.kind, p.sessions?.[0]?.session]));

  const q1 = ask(A, 'calm-finch'), [a2] = await fresh(1);
  is('a question is another alert, beside the first', ['n2', 'A ghost has a question for you', true], [a2?.category, a2?.alert.title, !!a2?.collapse && a2.collapse !== a1?.collapse]);
  is('...which opens as one', [200, { open: 'ask', ghost: 'calm-finch', id: q1 }], await open(a2?.id));
  const status = (s) => put(path.join(A.fleet, 'f1.json'), JSON.stringify({ session_id: 'f1', sock: 'cf-ghosts', slot: 'calm-finch', cwd: '/x', status: s, ts: now() }));
  status('working'); await sleep(1300); status('ready');
  await until(() => web().length >= 2); await sleep(600);
  is('the turn that asked is not an answer too: the app is quiet, the browser is told as before', [0, ['needs-you', 'answer']], [apple.pushes.length, web().map(p => p.kind)]);

  const h2 = hold(B, 'amber-otter'), [a3] = await fresh(1);
  is('a ghost on the paired machine rings here, and says which machine', ['n1', 200, { open: 'hold', ghost: 'amber-otter', id: h2, host: 'vm' }], [a3?.category, ...await open(a3?.id)]);
  is('...and the browser is sent it as it is one of a ghost here', [3, 'amber-otter', 'ghosts on vm'], [web().length, ...['session', 'project'].map(k => web().at(-1)?.sessions?.[0]?.[k])]);

  // ── past three ────────────────────────────────────────────────────────────
  hold(A, 'steady-heron'); const [g1] = await fresh(1);
  is('the fourth joins one alert for the rest: no buttons, a sound', [undefined, 'attention', 'default', 'A session needs you'], [g1?.category, g1?.collapse, g1?.sound, g1?.alert.title]);
  is('...that opens the app as it was', [200, { open: 'home' }], await open(g1?.id));
  hold(B, 'amber-otter'); const [g2, ...more] = await fresh(1);
  is('the fifth, soon after, is counted without a sound', [0, 'attention', undefined, 'passive', '2 sessions need you'], [more.length, g2?.collapse, g2?.sound, g2?.['interruption-level'], g2?.alert.title]);
  await later(620); const again = await fresh(1, 2300);
  is('...and rings once the ten minutes are up, once', [['attention', 'default', '2 sessions need you']], again.map(a => [a.collapse, a.sound, a.alert.title]));

  // ── answered ──────────────────────────────────────────────────────────────
  // A question's answer is typed to the ghost before it is kept, and there is no session here to type to.
  close(A, 'calm-finch');
  const say = (what, body) => phone.api(A.base, 'POST', `/api/ghosts/${what}`, body).then(r => r.status);
  is('a button pressed too late is refused, for either kind', [200, 409, 409],
     [await say('hold-answer', { slug: 'swift-wren', id: h1, answer: 'no' }), await say('hold-answer', { slug: 'swift-wren', id: h1, answer: 'once' }),
      await say('ask-answer', { slug: 'calm-finch', id: q1, text: 'yes' })]);
  is('the alert of an answered request still finds it', [200, { open: 'hold', ghost: 'swift-wren', id: h1 }], await open(a1?.id));
  // One of the last minutes: an older one is quiet at a first look anyway, and would show nothing here.
  apple.pushes.length = 0; hold(A, 'calm-finch'); const told = (await fresh(1)).length;
  await A.stop(); await A.start(); await sleep(2600);
  is('a fleet-serve that starts again rings for none of it twice', [1, 0], [told, apple.pushes.length]);

  // ── Apple does not take it ────────────────────────────────────────────────
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) close(A, g);
  close(B, 'amber-otter'); await later(700);

  // ── at the desk ───────────────────────────────────────────────────────────
  // A reading of the keyboard is kept for five seconds, which `later(6)` steps over.
  desk(true); await later(6); apple.pushes.length = 0;
  const h5 = hold(A, 'swift-wren'); await sleep(2500); const at = apple.pushes.length;
  desk(false); await later(6); const [l1, ...l2] = await fresh(1);
  is('while he is at the desk it waits, and rings when he leaves', [0, 0, h5], [at, l2.length, (await open(l1?.id))[1].id]);
  desk(true); await later(6); hold(A, 'steady-heron'); await sleep(2500); await later(620); desk(false); await later(6); await sleep(2500);
  is('...and not at all when he stayed for ten minutes, as every other push', 0, apple.pushes.length);
  close(A, 'steady-heron');

  // ── Apple, again ──────────────────────────────────────────────────────────
  apple.answer = () => ({ status: 500, reason: 'InternalServerError' });
  const q2 = ask(A, 'calm-finch'), [f1] = await fresh(1);
  apple.answer = () => ({ status: 200 });
  await later(70); const [f2, ...f3] = await fresh(1, 2300);
  is('one Apple did not take is sent again a minute later, as itself', [0, 'n2', 'default', true, q2], [f3.length, f2?.category, f2?.sound, !!f1?.id && f2?.id === f1.id, (await open(f2?.id))[1].id]);
  await A.cli('push', 'apns', '--details', 'on');
  hold(B, 'amber-otter'); const [d1] = await fresh(1);
  is('with the details on it names the ghost, and still not what it asks', [{ title: 'amber-otter needs you', body: 'ghosts on vm' }, 'n1', false], [d1?.alert, d1?.category, JSON.stringify(d1 || {}).includes(SECRET)]);

  // ── the paired machine goes away and comes back ───────────────────────────
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) close(A, g);
  await later(700); await B.stop(); await sleep(2500); apple.pushes.length = 0; await B.start();
  const h6 = hold(B, 'amber-otter'), back = await fresh(1, 2500);
  is('a machine that was away rings for what is new there and for nothing it had', [[h6]], [await Promise.all(back.map(async a => (await open(a.id))[1].id))]);

  // ── the app and the browser on one phone ──────────────────────────────────
  // Its sign-in ran out while this check moved the clock.
  await tablet.assert(A.base); put(FROM, '100.64.0.9');
  is('control: the browser subscribes from the app\'s address', 201, (await tablet.api(A.base, 'POST', '/api/push/subscribe', site.sub())).status); fs.rmSync(FROM);
  await sleep(1300); const had = web().length;
  apple.answer = () => ({ status: 500, reason: 'InternalServerError' });
  hold(A, 'steady-heron'); await until(() => web().length > had); await sleep(1300); apple.pushes.length = 0;
  apple.answer = () => ({ status: 200 });
  await later(70); await sleep(2500);
  is('when Apple does not take it, the browser on that phone is told, once, and the app is not tried again', [['steady-heron'], 0], [web().slice(had).flatMap(p => (p.sessions || []).map(x => x.session)), apple.pushes.length]);
  is('what is asked is in no log and in no file of the alerts', [], [A.log, B.log, path.join(T, 'laptop', 'serve-push-open.json')].filter(f => !read(f) || read(f).includes(SECRET)).map(f => path.basename(f)));
  is('no connection was made off this machine', [], [...new Set(read(path.join(T, 'net.log')).split('\n').filter(l => l && !/^(localhost|127\.0\.0\.1|::1) /.test(l)))]);
} finally { await finish(); }
process.exit(0);
