// One assistant, one place on every screen. The menu's Assistant row opens it as a panel, on the
// first page (the sea, which has no card of its own) and on every other, and it is one conversation,
// one voice, the same options (agent.js). Floating, it read as a second assistant and covered the
// page, so nothing floats: the row opens the panel, and says what the assistant is doing. The
// panel is not a page: opening and closing it leaves the history as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browse } from './helpers/browse.mjs';
import { sleep } from '../../../lib/browser.mjs';

const AWAY = [['#/', '.fboat'], ['#/map', '.ocean'], ['#/p/acme-web', '.main h1'], ['#/p/acme-web/s/onboarding', '.sess-head'],
  ['#/automations', '.main h1'], ['#/activity', '.main h1'], ['#/settings', '.main h1'], ['#/admin', '.main h1']];
const ROUTING = 'Working out where it goes…';          // ship.routing, the state a held /api/route keeps

for (const [size, width, height] of [['desk', 1440, 900], ['phone', 390, 844]]) {
  test(`${size} ${width}×${height}: the assistant is the menu row's panel on the first page and everywhere else, one conversation in all`, { timeout: 300000 }, async (t) => {
    const { b, click, press, until, go } = await browse(t, { width, height });
    const problems = [];
    const want = (ok, msg) => { if (!ok) problems.push(`${size}: ${msg}`); return ok; };
    const q = (s) => b.evaluate((sel) => !!document.querySelector(sel), s);
    const text = (s) => b.evaluate((sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim() ?? null, s);
    // true once `fn` holds, false if it has not in `ms`: a check that fails is a row, not a timeout
    const soon = async (fn, ms = 5000) => { for (let i = 0; i < ms / 100; i++) { if (await fn()) return true; await sleep(100); } return false; };
    const has = (s, words) => soon(async () => ((await text(s)) || '').includes(words));
    // same-document, as a link does: a reload would start a new conversation and prove nothing
    const hash = async (h, ready) => {
      await b.evaluate((x) => { location.hash = x; }, h);
      return want(await soon(() => b.evaluate((x, s) => location.hash === x && !!document.querySelector(s), h, ready)), `${h} never showed ${ready}`);
    };
    const say = async (box, words) => { await click(`${box} form input`); await b.call('Input.insertText', { text: words }); await sleep(100); await press('Enter'); };
    const choose = async (box, label) => {
      if (!want(await q(`${box} .select`), `${box} has no "Talking to" picker`)) return;
      await click(`${box} .select`);
      const ok = await soon(() => b.evaluate((l) => {
        document.querySelectorAll('#t-pick').forEach(x => x.removeAttribute('id'));
        const o = [...document.querySelectorAll('.select-list [role=option]')].find(e => e.textContent.trim() === l);
        if (o) o.id = 't-pick';
        return !!o;
      }, label));
      if (want(ok, `${box}'s picker has no "${label}"`)) await click('#t-pick'); else await press('Escape');
    };
    const pick = (box) => text(`${box} .select .select-v`);
    // A phone's Requests rail covers the page; it is not what this is about
    const unrail = async () => { if (size === 'phone' && await q('.rail')) await click('.rail-head .x'); };
    // On a phone the row is in the drawer the menu button opens. The row TOGGLES the panel, so
    // this opens it only if it is not open already.
    const entry = async () => {
      if (await q('.assistant')) return;
      if (size === 'phone') { await click('.menu-btn'); await sleep(300); }
      await click('.side .as-entry');
    };
    const shut = async () => { if (await q('.assistant')) { await click('.assistant .as-head .x'); await soon(async () => !(await q('.assistant'))); } };
    const nav = () => b.call('Page.getNavigationHistory', {});

    // The first page: the sea, no card, no floating button, no voice bar; the panel is the row's
    await go('/', '.fboat');
    await sleep(800);
    want(!(await q('.home-agent')), 'the first page still draws the assistant card');
    want(!(await q('.as-launch')), 'a floating Assistant button is on the first page');
    want(!(await q('.voicebar')), 'a voice bar is on the first page');
    await entry();
    if (want(await soon(() => q('.assistant')), 'the row on the first page opened no panel')) {
      want(await q('.assistant .as-target [role=combobox]'), 'the panel has no "Talking to" picker');
      want((await pick('.assistant .as-target')) === 'Auto', `the panel talks to ${await pick('.assistant .as-target')}, not Auto`);
      want(await q('.assistant .voice-opts-btn'), 'the panel has no Voice options');
    }
    await shut();

    // Every screen has the row, and nothing floats
    for (const [h, ready] of AWAY) if (await hash(h, ready)) want(await soon(() => q('.side .as-entry')) && !(await q('.as-launch')), `${h} has no Assistant row, or a floating button`);

    // Said in the panel on the first page, read in the panel on another screen
    await hash('#/', '.fboat');
    await entry();
    const one = 'check the payment tests, from the first page';
    if (want(await soon(() => q('.assistant')), 'the row on the first page opened no panel')) {
      await say('.assistant', one);
      want(await has('.assistant .as-feed', one), 'the panel did not show what was typed in it');
    }
    await unrail();
    await hash('#/map', '.ocean');
    await entry();
    if (want(await soon(() => q('.assistant')), 'the panel is not there on the map'))
      want(await has('.assistant .as-feed', one), 'the panel on the map does not have what was said on the first page');

    // ...and the reverse: said on the map, there on the first page
    const two = 'open the invoice tests, from the map';
    if (await q('.assistant')) {
      await say('.assistant', two);
      want(await has('.assistant .as-feed', two), 'the panel did not show what was typed on the map');
    }
    await unrail();
    await hash('#/', '.fboat');
    await sleep(600);
    await entry();
    want(await has('.assistant .as-feed', two), 'the panel on the first page does not have what was said on the map');
    want(!(await q('.as-launch')), 'going to the first page left a floating button');
    await shut();

    // Same controls everywhere: a lead chosen in the panel is what the router is told
    await entry();
    await choose('.assistant .as-target', 'acme-web lead');
    if (await q('.assistant .as-target')) want((await pick('.assistant .as-target')) === 'acme-web lead', `the panel's picker reads ${await pick('.assistant .as-target')} after choosing acme-web lead`);

    // Busy: a request held at the router keeps the assistant at "working out where it goes"
    const held = [];
    await b.call('Fetch.enable', { patterns: [{ urlPattern: '*/api/route*' }] });
    const off = b.onEvent((m, p) => { if (m === 'Fetch.requestPaused') held.push(p); });
    try {
      await say('.assistant', 'look at the failing build');
      if (want(await soon(async () => held.length > 0), 'nothing reached the router')) {
        const page = JSON.parse(held[0].request.postData || '{}').page || {};
        want(page.project === 'acme-web', `the router was told the page is ${JSON.stringify(page.project)}, not the chosen acme-web`);
      }
      want(await has('.side .as-entry', ROUTING), `on the first page the row reads ${JSON.stringify(await text('.side .as-entry'))}, not ${JSON.stringify(ROUTING)}`);
      want(!(await q('.voicebar')), 'on the first page a bar of its own shows the assistant at work');
      want(await q('.assistant .stop-all, .as-live-btn.stop'), 'there is no Stop on screen on the first page while a request is in flight');
      await unrail();
      await hash('#/map', '.ocean');
      want(await has('.side .as-entry', ROUTING), `away from the first page the row reads ${JSON.stringify(await text('.side .as-entry'))}, not ${JSON.stringify(ROUTING)}`);
      const named = await b.evaluate(() => document.querySelector('.side .as-entry')?.getAttribute('aria-label') || '');
      want(named.includes(ROUTING), `the row is named ${JSON.stringify(named)} while routing`);
      want(!(await q('.voicebar')), 'a bar of its own shows the state as well as the row');
      want(await q('.as-live-btn.stop'), 'there is no Stop on screen while a request is in flight');
    } finally {
      off();
      for (const p of held) await b.call('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
      await b.call('Fetch.disable', {});
    }
    want(await soon(async () => !((await text('.side .as-entry')) || '').includes(ROUTING)), 'the row still says it is routing after the router answered');

    // The panel on the map has the lead chosen on the first page, and Voice options
    await unrail();
    await entry();
    if (want(await soon(() => q('.assistant')), 'the row opened no panel')) {
      want((await pick('.assistant .as-target')) === 'acme-web lead', `the panel talks to ${JSON.stringify(await pick('.assistant .as-target'))}, not the acme-web lead chosen before`);
      want(await q('.assistant .voice-opts-btn'), 'the panel has no Voice options');
      await choose('.assistant .as-target', 'Auto');
    }
    await shut();

    // The panel is not a page: back after opening and closing it is the screen before
    await hash('#/automations', '.main h1');
    await hash('#/map', '.ocean');
    await unrail();
    const was = await nav();
    await entry();
    await soon(() => q('.assistant'));
    await shut();
    const now = await nav();
    want(now.entries.length === was.entries.length && now.currentIndex === was.currentIndex,
      `opening and closing the panel moved the history from ${was.currentIndex}/${was.entries.length} to ${now.currentIndex}/${now.entries.length}`);
    await b.evaluate(() => history.back());
    want(await soon(() => b.evaluate(() => location.hash === '#/automations')), `the browser's back went to ${await b.evaluate(() => location.hash)}, not the automations it came from`);
    // and the app's own back, from a session opened from the map
    await hash('#/map', '.ocean');
    await hash('#/p/acme-web/s/onboarding', '.sess-head .back-link');
    await entry();
    await soon(() => q('.assistant'));
    await shut();
    await click('.sess-head .back-link');
    want(await soon(() => b.evaluate(() => location.hash === '#/map')), `the session's back went to ${await b.evaluate(() => location.hash)}, not the map it was opened from`);

    assert.deepEqual(problems, []);
  });
}
