// Every overlay in the team app is the app's own, and closes the way the others do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { browse } from './helpers/browse.mjs';
import { findChrome, sleep } from '../../../lib/browser.mjs';

const TEAM = new URL('..', import.meta.url).pathname;
const files = (dir, re) => fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)).filter(f => re.test(f));

// The browser's confirm(), alert() and prompt() are grey system boxes titled with the server's
// address, and a headless screenshot never shows them. Deleting the AI key asked with one. A
// call is the bare name, or window.'s, followed by "(": setConfirm( and <Confirm are not it.
test('no native confirm, alert or prompt in the team app or its shared screens', () => {
  const src = [...files(path.join(TEAM, 'web/src'), /\.jsx?$/), ...files(path.join(TEAM, '../../web/ui'), /\.jsx?$/)];
  assert.ok(src.length > 20, `read ${src.length} source files`);
  const hits = [];
  for (const f of src) {
    const text = fs.readFileSync(f, 'utf8');
    // A file's own async function of one of those names is not the dialog, where it is awaited: the
    // dialogs return no promise. Only the awaited call is let through, so a bare or window. one in
    // the same file is still a hit.
    const own = [...text.matchAll(/\bconst (confirm|alert|prompt) = async\b/g)].map(m => m[1]);
    text.split('\n').forEach((line, i) => {
      let code = line.replace(/\/\*.*?(\*\/|$)/g, '').replace(/\/\/.*$/, '');
      for (const n of own) code = code.replace(new RegExp(`\\bawait ${n}\\(`, 'g'), 'await own(');
      if (/(^|[^\w.$]|window\.)(confirm|alert|prompt)\s*\(/.test(code)) hits.push(`${path.relative(TEAM, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], 'a native dialog');
});

// More, on a session's page, closed only when the mouse left it: on a touch screen it stayed
// open until one of its actions was picked, and Esc did nothing.
test('More closes on Esc, a press outside it, and its button', { timeout: 120000 }, async (t) => {
  if (!findChrome()) { t.skip('no Chrome on this machine'); return; }
  const { b, press, click, go } = await browse(t);
  const BTN = '.menu-wrap > .btn';
  await go('/p/acme-web/s/onboarding', '.owner-pick');
  const st = () => b.evaluate((s) => ({
    open: !!document.querySelector('.menu-wrap .menu'),
    onBtn: document.activeElement === document.querySelector(s),
  }), BTN);
  const shut = async (what) => { for (let i = 0; i < 30 && (await st()).open; i++) await sleep(50); assert.equal((await st()).open, false, what); };

  await click(BTN); assert.equal((await st()).open, true, 'a click opens it');
  await press('Escape'); await shut('Esc closes it');
  assert.equal((await st()).onBtn, true, 'and puts the focus back on More');
  await click(BTN); assert.equal((await st()).open, true);
  await click('.sess-head h1');
  await shut('a press outside closes it');
  await click(BTN); assert.equal((await st()).open, true);
  await click(BTN); await shut('More again closes it');
});

// A toast is the one thing still drawn over a page, and on a session's page the foot of the
// screen is the composer: it stacks above that, measured, and takes the corner where there is none.
test('a toast stacks above the composer', { timeout: 120000 }, async (t) => {
  if (!findChrome()) { t.skip('no Chrome on this machine'); return; }
  const { b, click, until, go } = await browse(t);
  const overlaps = () => b.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const hit = (a, z) => a.left < z.right && z.left < a.right && a.top < z.bottom && z.top < a.bottom;
    const composer = document.querySelector('.composer');
    const toasts = [...document.querySelectorAll('.toast')];
    if (!toasts.length) return ['no toast'];
    return toasts.filter(el => composer && hit(box(el), box(composer))).map(el => `toast "${el.textContent}" on the composer`);
  });
  // More, Schedule a message, In 30 min: the session page's own way to a toast
  const schedule = async () => {
    await click('.menu-wrap > .btn');
    // by its words: the menu's rows come and go (Details, Switch agent, Voice mode, a label), and
    // the position this was written against was the second until a row was added above it
    await until('the Schedule row', () => {
      for (const x of document.querySelectorAll('#t-sched')) x.removeAttribute('id');
      const row = [...document.querySelectorAll('.menu-wrap .menu > button')].find(x => /^\s*Schedule a message/.test(x.textContent));
      row?.setAttribute('id', 't-sched');
      return !!row;
    });
    await click('#t-sched');
    await click('.modal .quick .btn');
    await until('a toast', () => !!document.querySelector('.toast'));
  };
  const gone = () => until('the toasts to go', () => !document.querySelector('.toast'));

  // a session that is working: one that needs the owner opens its request sheet over the page by itself
  await go('/p/acme-web/s/onboarding', '.composer');
  await schedule();
  assert.deepEqual(await overlaps(), [], 'a session page, 1280 wide');
  await gone();

  // the same address again is not a navigation, so the phone round reloads to start clean
  await b.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await b.call('Page.reload', {});
  await until('the composer', () => innerWidth === 390 && !!document.querySelector('.composer'));
  await schedule();
  assert.deepEqual(await overlaps(), [], 'a session page, 390 wide');
});
