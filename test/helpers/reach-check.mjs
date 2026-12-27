#!/usr/bin/env node
// reach-check — what a person reaches for can be reached, in a real browser on the fixture fleet.
// Three things the team app's browser tests found in the shared screens (web/ui), each asked here
// of the phone client, which draws the same screens:
//
//     node test/helpers/reach-check.mjs [--web <dir>]   # "name <US> want <US> got" rows
//
// --web serves another copy of the client (a built one broken on purpose, to watch a row go red).
//
// WHAT EACH PART IS FOR:
//   - a popover walked out of with the keyboard closes (select.jsx Popover). Voice options, in the
//     assistant panel, holds the page's LAST tab stop, so a Tab from its last control leaves the
//     document and the focusout carries no relatedTarget: the box stayed open while the focus went
//     on round the page. The window going to another app gives the same focusout, and there it
//     must stay open, so both are asked. Headless Chrome keeps a page focused whatever tab is in
//     front (measured: document.hasFocus() still true after Target.activateTarget on another tab),
//     so the app switch is what the page is handed when it happens: a blur and a focusout with no
//     relatedTarget on the focused control, and a blur on window, with document.activeElement left
//     where it was.
//   - the desk's sidebar in a short window (ui.css .side-mid). At 1440 x 520 it held 831 px of
//     content and clipped the rest: the project search and the foot could not be reached by any
//     pointer. Asked at 520, 700 and 900 tall: the search and the foot's settings are on screen and
//     are what a press at their centre lands on, before and after a wheel over the sidebar; the
//     last project comes into reach under that wheel; every stop the keyboard reaches above the
//     search is in view, not behind the pinned section; nothing moves when the list arrives; and
//     neither the window nor the sidebar scrolls sideways.
//   - the boat above an open card (shiptip.jsx, on the sea). On a dense fleet a boat's card covers
//     the boat straight above it, and a pointer moved straight up landed on the card and stayed
//     there. The move is one jump, as a quick hand makes it between two frames: a slow walk crosses
//     the upper boat's name, which sits under the card's edge here, and that name is the boat, so a
//     walk passes on the broken card too. Then what the card must still do: hold while the pointer
//     is over it where it covers only water, close when the pointer leaves, and, held open by a
//     finger on a phone, take a tap on itself rather than pass it to the boat under it.
//   ONE BROWSER AT A TIME: the suite's ceiling is four.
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

// Nothing waits on a yes (the first page would open it as a sheet over everything), and with
// ?hold=1 the project list is held back until the page says to release it.
const INJECT = `(() => {
  const hold = new URLSearchParams(location.search).get('hold') === '1';
  let release; window.__release = new Promise((r) => { release = r; }); window.__releaseNow = () => release();
  const real = window.fetch.bind(window);
  const json = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  window.fetch = async (u, o) => {
    const s = String((u && u.url) || u);
    if (/fixtures\\/jarvis\\.json/.test(s)) return json({ ...await (await real(u, o)).json(), pending: [] });
    if (hold && /fixtures\\/projects\\.json/.test(s)) await window.__release;
    return real(u, o);
  };
})();`;

// Frames 300 ms late, and Preact's 35 ms fallback for a frame with them: every plain effect runs
// late. For the boat part, where the card is asked to hold the pointer the moment it is drawn: a
// listener put on by a plain effect lost that race now and then on a busy runner, and loses it
// every time here.
const LATE_EFFECTS = `(() => {
  const raf = window.requestAnimationFrame.bind(window), later = window.setTimeout.bind(window);
  window.requestAnimationFrame = (f) => raf((t) => later(() => f(t), 300));
  window.setTimeout = (f, ms, ...a) => later(f, ms === 35 ? 300 : ms, ...a);
})();`;

// A desk with a mouse, declared: a CI runner has no pointing device (dialogs-check.mjs).
const MOUSE = ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'];

let b = null, srv = null;
const start = async (opts) => {
  try { b = await wholeApp(launch(opts)); }
  catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { skipGroup('what a person reaches for', 'no chrome to reach in'); done(0); }
    throw e;
  }
  await b.call('Page.enable', {});
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
};
const until = async (fn, ms = 8000, ...a) => {
  const end = Date.now() + ms;
  for (;;) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(80); }
};
// The first page, unlocked as a person unlocks the demo, a fresh document every time.
const open = async (query = '') => {
  await b.call('Page.navigate', { url: 'about:blank' });
  await b.call('Page.navigate', { url: `${srv.base}/index.html${query}#/` });
  return until(() => {
    const e = [...document.querySelectorAll('.auth-card button')].find(x => /without it/i.test(x.textContent));
    if (e) e.click();
    return !!document.querySelector('nav.side .brand');
  }, 15000);
};
const mouse = (x, y, type = 'mouseMoved', extra = {}) => b.call('Input.dispatchMouseEvent',
  { type, x, y, button: type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left', clickCount: type === 'mouseMoved' || type === 'mouseWheel' ? 0 : 1, ...extra });
const key = async (k, shift = false) => {
  const code = { Tab: 9, Enter: 13, Escape: 27 }[k] || 0;
  for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0, ...(type === 'keyDown' && k === 'Enter' ? { text: '\r' } : {}) });
};

try {
  srv = await serveDir(WEB);

  // ── 1. a popover walked out of with the keyboard ─────────────────────────────────────────────
  await start({ width: 1440, height: 900, scale: 1, mobile: false, args: MOUSE });
  is('the page opens unlocked', true, !!(await open()));
  await b.evaluate(() => { document.querySelector('.side .as-entry')?.click(); return null; });
  const BTN = '.assistant .voice-opts-btn';
  await until((s) => !!document.querySelector(s), 5000, BTN);
  const pop = () => b.evaluate((s) => {
    const btn = document.querySelector(s), wrap = btn?.closest('.pop');
    const box = btn && document.getElementById(btn.getAttribute('aria-controls') || '');
    const a = document.activeElement;
    return { open: btn?.getAttribute('aria-expanded') === 'true' && !!box, where: wrap?.contains(a) ? (a === btn ? 'button' : 'inside') : a === document.body ? 'body' : 'outside' };
  }, BTN);
  const shut = async () => { for (let i = 0; i < 20 && (await pop()).open; i++) await sleep(50); return (await pop()).open ? 'open' : 'closed'; };
  // Each case starts from the box closed and opened from the keyboard, so one that fails leaves
  // nothing open for the next to toggle shut.
  const reopen = async () => {
    if ((await pop()).open) { await b.evaluate((s) => { document.querySelector(s).click(); return null; }, BTN); await shut(); }
    await b.evaluate((s) => { document.querySelector(s).focus(); return null; }, BTN);
    await key('Enter');
    return until((s) => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', 2000, BTN);
  };
  // The case reported: the popover holds the page's last tab stop, so the row below asks of it.
  is('the popover: Voice options holds the page\'s last tab stop (the case the rows below ask of)', true, await b.evaluate((s) => {
    const all = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')].filter(e => e.tabIndex >= 0 && !e.disabled && e.getClientRects().length);
    return all.findIndex(e => e.matches(s)) === all.length - 1;
  }, BTN));
  await reopen();
  // Tab through it to its end: open at every stop inside, and the Tab past the last closes it.
  const walked = [];
  let p = await pop();
  for (let i = 0; i < 12 && p.where !== 'body' && p.where !== 'outside'; i++) {
    if (!p.open) walked.push(`closed at stop ${i}`);
    await key('Tab'); await sleep(120); p = await pop();
  }
  is('the popover: Enter opens it and Tab walks its controls with it open', '', walked.join(', '));
  is('the popover: a Tab from its last control, out of the document, closes it', 'body closed', `${p.where} ${await shut()}`);

  // The window going to another app: what the page is handed (above), then coming back. Green on
  // the code before the fix too: it is here so the fix cannot close on every focusout that has
  // no relatedTarget, which is the shortcut that reads the same in a quick test.
  await reopen();
  await key('Tab'); await sleep(120);
  await b.evaluate(() => {
    const el = document.activeElement;
    el.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    window.dispatchEvent(new FocusEvent('blur'));
    return null;
  });
  await sleep(400);
  is('the popover: the window going to another app leaves it open', 'open', (await pop()).open ? 'open' : 'closed');
  await b.evaluate(() => {
    window.dispatchEvent(new FocusEvent('focus'));
    const el = document.activeElement;
    el.dispatchEvent(new FocusEvent('focus', { relatedTarget: null }));
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }));
    return null;
  });
  await sleep(200);
  is('...and coming back finds it open with the focus where it was', 'open inside', `${(await pop()).open ? 'open' : 'closed'} ${(await pop()).where}`);
  // The focus moved to another element of the page still closes it, as it did.
  await reopen();
  await b.evaluate(() => { document.querySelector('.side .search').focus(); return null; });
  is('the popover: the focus moved to another element of the page closes it', 'closed', await shut());
  // A press on the button opens it with the focus on the button; Shift+Tab from there leaves.
  if ((await pop()).open) { await b.evaluate((s) => { document.querySelector(s).click(); return null; }, BTN); await shut(); }
  const at = await b.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, BTN);
  await mouse(at.x, at.y, 'mousePressed'); await mouse(at.x, at.y, 'mouseReleased');
  await until((s) => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', 2000, BTN);
  is('the popover: a press opens it, the focus on its button', 'open button', `${(await pop()).open ? 'open' : 'closed'} ${(await pop()).where}`);
  await key('Tab', true);
  is('the popover: a Shift+Tab from its button closes it', 'closed', await shut());
  await b.close(); b = null;

  // ── 2. the desk's sidebar in a short window ──────────────────────────────────────────────────
  await start({ width: 1440, height: 900, scale: 1, mobile: false, args: MOUSE });
  for (const h of [520, 700, 900]) {
    const W = `the sidebar at 1440x${h}`;
    await b.viewport(1440, h);
    // The list held back until the rest is drawn, then let in: nothing the person can see moves.
    await open('?hold=1');
    await until(() => !!document.querySelector('nav.side .usage .u-line .u-text'), 5000);
    await sleep(400);
    const rects = () => b.evaluate(() => ['.side .search', '.side-foot'].map((s) => {
      const r = document.querySelector(s)?.getBoundingClientRect();
      return r ? [r.left, r.top, r.width, r.height].map(Math.round).join(',') : 'none';
    }).join(' '));
    const held = await rects();
    await b.evaluate(() => { window.__releaseNow(); return null; });
    await until(() => document.querySelectorAll('.side-list a.nav').length >= 5, 8000);
    await sleep(400);
    is(`${W}: the project list landing moves neither the search nor the foot`, held, await rects());
    // A box is reached when it is on screen and a press at its centre lands on it.
    const reach = (sel) => b.evaluate((s) => {
      const el = typeof s === 'string' ? document.querySelector(s) : null;
      if (!el) return 'missing';
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return `off screen at ${Math.round(r.top)}`;
      const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 1));
      return hit && (el === hit || el.contains(hit)) ? 'reached' : `under ${hit ? hit.className || hit.tagName : 'nothing'}`;
    }, sel);
    is(`${W}: the project search is on screen, and a press on it lands on it`, 'reached', await reach('.side .search'));
    is(`${W}: ...and so is the foot's settings`, 'reached', await reach('.side-foot a.icon-btn'));
    is(`${W}: ...and the Projects heading, the corner its "as of" line is set in (ui.css .side-note)`, 'reached', await reach('.side-sec > span'));
    // The accounts line scrolls with the links: a wheel's turn from the top brings it in.
    const over = await b.evaluate(() => { const r = document.querySelector('nav.side').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 3 }; });
    await mouse(over.x, over.y, 'mouseWheel', { deltaX: 0, deltaY: 200 }); await sleep(400);
    is(`${W}: one turn of the wheel from the top brings the accounts line into reach`, 'reached', await reach('.side .usage'));
    await b.evaluate(() => { const m = document.querySelector('.side-mid') || document.querySelector('.side-list'); if (m) m.scrollTop = 0; return null; });
    await sleep(200);
    is(`${W}: neither the window nor the sidebar scrolls sideways`, '0 0', await b.evaluate(() => {
      const m = document.querySelector('.side-mid') || document.querySelector('.side');
      return `${document.documentElement.scrollWidth - innerWidth} ${m.scrollWidth - m.clientWidth}`;
    }));
    // The keyboard from the first link to the search: each stop is in view, not behind the
    // pinned section (WCAG 2.4.11), and not off the bottom of the window.
    await b.evaluate(() => { document.querySelector('.side a.nav').focus(); return null; });
    const hidden = [];
    for (let i = 0; i < 30; i++) {
      const s = await b.evaluate(() => {
        const a = document.activeElement;
        if (!a || a.matches('.side .search') || !a.closest('nav.side')) return { stop: true };
        const r = a.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { name: (a.textContent || a.getAttribute('aria-label') || a.className).trim().replace(/\s+/g, ' ').slice(0, 24), ok: r.top >= 0 && r.bottom <= innerHeight && !!hit && (a === hit || a.contains(hit)) };
      });
      if (s.stop) break;
      if (!s.ok) hidden.push(s.name);
      await key('Tab'); await sleep(60);
    }
    is(`${W}: every stop the keyboard reaches above the search is in view`, '', hidden.join(', '));
    // The wheel, over the sidebar, to its end: the last project, the search and the foot.
    for (let i = 0; i < 12; i++) { await mouse(over.x, over.y, 'mouseWheel', { deltaX: 0, deltaY: 200 }); await sleep(60); }
    await sleep(400);
    is(`${W}: a wheel over the sidebar brings the last project into reach`, 'reached', await reach('.side-list a.nav:last-of-type'));
    is(`${W}: ...with the search still on screen and pressed where it is`, 'reached', await reach('.side .search'));
    is(`${W}: ...and the foot's settings`, 'reached', await reach('.side-foot a.icon-btn'));
  }
  await b.close(); b = null;

  // ── 3. the boat above an open card ───────────────────────────────────────────────────────────
  for (const [size, opts] of [['desk', { width: 1440, height: 900, scale: 1, mobile: false, args: MOUSE }],
                              ['phone', { width: 393, height: 852, scale: 2, mobile: true }]]) {
    await start(opts);
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: LATE_EFFECTS });
    await open();
    await until(() => !!document.querySelector('.sea-map .sea-stage:not(.sk) .sea-flag[data-project="acme-api"]'), 10000);
    await sleep(600);
    await b.evaluate(() => { document.querySelector('.sea-flag[data-project="acme-api"]').click(); return null; });
    await until(() => document.querySelector('.sea-map.near') && !document.querySelector('.sea-map[data-moving]'), 5000);
    await sleep(500);
    const away = { x: opts.width - 12, y: opts.height - 12 };
    const tipNow = () => b.evaluate(() => { const t = document.querySelector('.ship-tip'); if (!t) return null; const r = t.getBoundingClientRect(); return { who: t.querySelector('.tip-who b')?.textContent || '', l: r.left, t: r.top, r: r.right, b: r.bottom }; });
    const hulls = () => b.evaluate(() => [...document.querySelectorAll('.sea-map a.fboat')].map((a) => {
      const r = a.querySelector('svg').getBoundingClientRect();
      return { name: a.dataset.session, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
    }).filter(o => o.x > 0 && o.x < innerWidth && o.y > 80 && o.y < innerHeight));
    // The pair: a boat whose open card covers the middle of the boat straight above it.
    let pair = null;
    for (const lo of (await hulls()).sort((a, z) => z.y - a.y)) {
      await mouse(away.x, away.y); await sleep(350);
      await mouse(lo.x, lo.y);
      const tip = await until(() => document.querySelector('.ship-tip') && true, 1500) && await tipNow();
      if (!tip) continue;
      const up = (await hulls()).filter(o => o.name !== lo.name && o.y < lo.y && Math.abs(o.x - lo.x) < o.w / 2 && o.x > tip.l && o.x < tip.r && o.y > tip.t && o.y < tip.b).sort((a, z) => z.y - a.y)[0];
      if (up) { pair = { lo, up, tip }; break; }
    }
    is(`${size}: on acme-api a boat's open card covers the boat straight above it (the case the rows below ask of)`, true, !!pair);
    if (pair) {
      const { lo, up } = pair;
      await mouse(lo.x, up.y);
      await sleep(500);
      is(`${size}: the pointer moved straight up from ${lo.name}, its card open, is on ${up.name}`, up.name, await b.evaluate((x, y) => {
        const e = document.elementFromPoint(x, y);
        return e?.closest('a.fboat')?.dataset.session || (e?.closest('.ship-tip') ? `the card` : e?.className?.baseVal ?? e?.className ?? 'nothing');
      }, lo.x, up.y));
      is(`${size}: ...and ${up.name} answers it: its card in place of ${lo.name}'s`, up.name, (await tipNow())?.who || 'no card');
      // The card can still be read: over a part of it that covers only water it holds, and off it
      // it closes, as off the ship. Water: no boat, name or flag under the point.
      await mouse(away.x, away.y); await sleep(350);
      await mouse(lo.x, lo.y);
      await until(() => !!document.querySelector('.ship-tip'), 1500);
      const tip = await tipNow();
      const water = await b.evaluate((t) => {
        const solid = [...document.querySelectorAll('.sea-map a.fboat, .sea-map .sea-flag')].map(n => n.getBoundingClientRect());
        const pts = [];
        for (let y = t.t + 6; y < t.b - 6; y += 6) for (let x = t.l + 6; x < t.r - 6; x += 6) {
          if (!solid.some(r => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2)) pts.push({ x, y, d: Math.hypot(x - (t.l + t.r) / 2, y - (t.t + t.b) / 2) });
        }
        return pts.sort((a, z) => a.d - z.d)[0] || null;
      }, tip);
      is(`${size}: ...the card covers some water to rest the pointer on`, true, !!water);
      if (water) {
        await mouse(water.x, water.y);
        await sleep(450);
        is(`${size}: the pointer resting on the card, over water, keeps ${lo.name}'s card open`, lo.name, (await tipNow())?.who || 'closed');
        await mouse(away.x, away.y);
        await sleep(500);
        is(`${size}: ...and leaving the card closes it`, 'closed', (await tipNow())?.who || 'closed');
      }
      // A finger: a press held on the boat shows the card, which then takes a tap on itself.
      if (size === 'phone') {
        await mouse(away.x, away.y); await sleep(350);
        await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await sleep(200);
        const hash = await b.evaluate(() => location.hash);
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: lo.x, y: lo.y }] });
        await sleep(700);
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const held = await until(() => document.querySelector('.ship-tip') && document.querySelector('.ship-tip .tip-who b')?.textContent, 1500);
        is('phone: a press held on a boat shows its card', lo.name, held || 'no card');
        const t2 = await tipNow();
        const onCard = t2 && up.x > t2.l && up.x < t2.r && up.y > t2.t && up.y < t2.b;
        is('phone: ...over the boat above it, as with the pointer', true, !!onCard);
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: up.x, y: up.y }] });
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(600);
        is(`phone: a tap on the card a finger holds opens nothing under it`, `${hash} ${lo.name}`, `${await b.evaluate(() => location.hash)} ${(await tipNow())?.who || 'closed'}`);
      }
    }
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  if (srv) srv.close();
}
done(0);
