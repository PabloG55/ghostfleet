#!/usr/bin/env node
// test/helpers/push-workers-ui-check.mjs — Settings → Notifications' "Notify me about workers too"
// (web/ui/views.jsx SwitchSection `sub`) in a real browser, on the fixture backend.
//
//     node test/helpers/push-workers-ui-check.mjs [web-dir]     one "name <US> want <US> got" row each
//     PUSH_SHOTS=<dir> node test/helpers/push-workers-ui-check.mjs   ...and stills there, at 390,
//                                                                       light and dark
//
// The fixture device has notifications through gf.fixture.push (web/api.js), a JSON {on, workers}
// that every flip is written back to, so what a tap changed is read where it was stored. The rows:
//   - the second switch is there only while this device's notifications are on;
//   - it reads OFF for a device that never answered: no field is off (fleet-serve workersOn), which
//     is what the daemon does with it too;
//   - a tap flips it and moves nothing: the panel keeps its rows, its height and its place, because
//     only the person's own action moves content, and this one has nothing to add or take away;
//   - what it flipped to is what comes back on the next visit;
//   - someone who chose only their ghosts has no workers, and no switch about them;
//   - it speaks Spanish.
// The daemon's half (what an OFF device is sent) is push-workers-check.mjs and the live push group.
// `web-dir` defaults to this checkout's web/, which must hold a built client (scripts/build-client.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const SHOTS = process.env.PUSH_SHOTS || '';
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

const W = 390, H = 844;
const KEY = 'gf.fixture.push';
// Every page gets the same reader: the Notifications panel, its switch rows, and where it stands.
// `sw(i)` marks row i's switch and says where its middle is and whether a press there reaches it
// (the switch's input lies over its drawing, so the span that holds both is the target).
const READER = `window.__pw = {
  panel() { return [...document.querySelectorAll('section.panel')].find(s => /^(Notifications|Notificaciones)$/.test((s.querySelector('h2')?.textContent || '').trim())) || null; },
  read() {
    const p = this.panel(); if (!p) return null;
    // Where it stands in the page's flow (offsetTop, not the screen: the scroller is the page's own
    // panel, not the window) and how far that scroller is scrolled, so "it moved" is either.
    let sc = p.parentElement; while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    return { rows: [...p.querySelectorAll('.set-row')].map(x => ({ label: x.querySelector('b')?.textContent || '', on: !!x.querySelector('input')?.checked })),
             loading: !p.querySelector('.set-row') && !p.querySelector('p.muted'), h: p.getBoundingClientRect().height,
             top: p.offsetTop, row0: p.querySelector('.set-row')?.offsetTop ?? null, scroll: sc && sc !== document.body ? sc.scrollTop : scrollY };
  },
  sw(i, scroll) {
    const el = this.panel()?.querySelectorAll('.set-row .switch')[i]; if (!el) return null;
    if (scroll) el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const top = document.elementFromPoint(x, y);
    return { x, y, on: el.contains(top) };
  },
};`;

let b = null, srv = null;
const errors = [];
try {
  srv = await serveDir(WEB);
  try {
    b = await wholeApp(launch({ width: W, height: H, scale: 2, mobile: true,
      args: ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'] }));
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { rows.push('#SKIP' + US + 'the workers switch in Settings, in a browser' + US + 'no chrome'); done(0); }
    throw e;
  }
  await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await b.call('Network.setBypassServiceWorker', { bypass: true });
  await b.call('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: READER });
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') errors.push(((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text) || '').split('\n')[0]);
  });
  const base = srv.base;
  const until = async (cond, ms = 6000) => {
    const t0 = Date.now();
    let v = await b.evaluate(cond).catch(() => null);
    while (!v && Date.now() - t0 < ms) { await sleep(80); v = await b.evaluate(cond).catch(() => null); }
    return v;
  };
  const drawn = () => b.evaluate(() => new Promise((r) => {
    const t = setTimeout(r, 3000, 0);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(0); }));
  })).catch(() => null);
  const read = () => b.evaluate(() => window.__pw.read());
  const stored = () => b.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, KEY);
  // A finger at the middle of switch i, once it stands still under the point (Settings arrives by a
  // change of screen, and holds its own scroll for a moment after: connect-settings-check.mjs says
  // what pressing too early cost there).
  let missed = '', pressedOn = null;
  const tap = async (i) => {
    let c = await b.evaluate((n) => window.__pw.sw(n, true), i), again = null;
    for (let k = 0; c && k < 20; k++) {
      await sleep(120); await drawn();
      again = await b.evaluate((n) => window.__pw.sw(n, false), i);
      if (again && again.on && Math.abs(again.x - c.x) < 0.5 && Math.abs(again.y - c.y) < 0.5) break;
      c = await b.evaluate((n) => window.__pw.sw(n, true), i);
    }
    const at = again || c;
    if (!at?.on) { missed ||= at ? `switch ${i} was never under the point at ${at.x},${at.y}` : `no switch ${i}`; return false; }
    pressedOn = await read();
    await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    return true;
  };
  // Settled: no switch waiting on its answer (the fixture's round trip is 240 ms).
  const settled = () => until(() => {
    const p = window.__pw.panel();
    return !!p && !!p.querySelector('.set-row') && ![...p.querySelectorAll('.set-row input')].some(x => x.disabled);
  }, 4000);

  async function settings(store, scheme = 'dark') {
    missed = '';
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await b.call('Page.navigate', { url: base + '/index.html' });
    await sleep(300);
    await b.evaluate((st) => { try { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(st)) localStorage.setItem(k, v); } catch {} return null; }, store);
    await visit();
  }
  // The page again, with what it stored kept: the next time the person opens Settings.
  async function visit() {
    await b.call('Page.navigate', { url: base + '/index.html' });
    const up = await until(() => {
      const e = [...document.querySelectorAll('button')].find(x => /^(continue without it|continuar sin eso)/i.test(x.textContent.trim()));
      if (e) e.click();
      return !!document.querySelector('.app .main');
    }, 60000);
    if (!up) throw new Error('the app never came up in a minute');
    await sleep(300);
    await b.evaluate(() => { document.querySelector('.modal .x')?.click(); location.hash = '#/settings'; return null; });
    if (!(await until(() => { const r = window.__pw.read(); return r && !r.loading; }, 8000))) throw new Error('Settings drew no Notifications panel');
    await b.evaluate(() => document.fonts.ready.then(() => 0));
    await settled();
    await b.evaluate(() => { window.__pw.panel().scrollIntoView({ block: 'center', behavior: 'instant' }); return null; });
    await sleep(300); await drawn();
  }
  // A still of the panel itself: scrolled to, and only once it STAYS on screen, since the screen puts
  // back a scroll that came in its first moment (web/ui/history.js) and a still taken then is of the
  // top of Settings.
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    for (let k = 0; k < 20; k++) {
      await b.evaluate(() => { window.__pw.panel()?.scrollIntoView({ block: 'center', behavior: 'instant' }); return null; });
      await sleep(250); await drawn();
      if (await b.evaluate(() => { const r = window.__pw.panel()?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; })) break;
    }
    await sleep(350);
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const labels = (r) => (r ? r.rows.map(x => x.label) : null);
  const ons = (r) => (r ? r.rows.map(x => x.on) : null);
  const MAIN = 'Tell this device when a session needs you';

  // ── notifications off on this device: no second switch ──
  await settings({ [KEY]: JSON.stringify({ on: false }) });
  let r = await read();
  is('notifications off: one switch, and no workers switch under it', [[MAIN], [false]], [labels(r), ons(r)]);
  await shot('push-off-390-dark');

  // ── on, and never answered: the workers switch is there, and off ──
  await settings({ [KEY]: JSON.stringify({ on: true }) });
  const before = await read();
  is('notifications on: the workers switch is the row under it', [MAIN, 'Notify me about workers too'], labels(before));
  is('...off for a device that never said (the default)', [true, false], ons(before));
  await shot('workers-off-390-dark');

  // ── a tap turns it on, and moves nothing ──
  // "Nothing moved" against the page as it stood at the press, not as it stood on arrival: the
  // screen holds its own scroll for a moment after it comes in, which is not the switch's doing.
  const moved = (a, z) => (a && z ? { rows: z.rows.length - a.rows.length, h: Math.abs(z.h - a.h), top: z.top - a.top, row0: z.row0 - a.row0, scroll: z.scroll - a.scroll } : 'no reading');
  const still = { rows: 0, h: 0, top: 0, row0: 0, scroll: 0 };
  is('the tap reached the workers switch', true, await tap(1) || missed);
  const at = pressedOn;
  await settled();
  const after = await read();
  is('...which turned it on', [true, true], ons(after));
  is('...stored as this device\'s answer', { on: true, workers: true }, await stored());
  is('...and nothing came or went: the same rows, the same height, in the same place, the same scroll', still, moved(at, after));
  await shot('workers-on-390-dark');
  await visit();
  is('...and it is on the next time Settings is opened', [true, true], ons(await read()));

  // ── and a second tap turns it off again ──
  is('a second tap reached it', true, await tap(1) || missed);
  const at2 = pressedOn;
  await settled();
  r = await read();
  is('...and turned it off', [true, false], ons(r));
  is('...moving nothing either', still, moved(at2, r));
  is('...stored off', { on: true, workers: false }, await stored());

  // ── the same, in light (the app draws dark whatever the system asks, web/index.html) ──
  await settings({ [KEY]: JSON.stringify({ on: true }) }, 'light');
  await shot('workers-off-390-light');
  await tap(1); await settled();
  is('in a light system scheme it flips the same', [true, true], ons(await read()));
  await shot('workers-on-390-light');

  // ── notifications turned off: the workers switch goes with them ──
  is('turning notifications off reached their switch', true, await tap(0) || missed);
  await settled();
  r = await read();
  is('...and the workers switch went with them', [[MAIN], [false]], [labels(r), ons(r)]);

  // ── only ghosts: no workers to be told about ──
  await settings({ [KEY]: JSON.stringify({ on: true, workers: true }), 'gf.fixture.uimode': 'ghosts' });
  r = await read();
  is('someone who chose only their ghosts has no workers switch', 1, r?.rows.length);

  // ── Spanish ──
  await settings({ [KEY]: JSON.stringify({ on: true }), 'gfw.lang': 'es' });
  is('it speaks Spanish', 'Avisar también por los workers', (await read())?.rows[1]?.label);
  await shot('workers-off-390-dark-es');

  is('no page error', [], errors);
} catch (e) {
  is('the run reached its end', 'yes', String((e && e.message) || e).slice(0, 200));
} finally {
  if (b) await b.close().catch(() => {});
  if (srv) await srv.close?.();
}
done(rows.some(r => r.startsWith('the run reached')) ? 1 : 0);
