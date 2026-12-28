#!/usr/bin/env node
// test/helpers/connect-settings-check.mjs — Settings → Connected apps (web/ui/connect.jsx) in a real
// browser, on the fixture backend: the sign-in switch of a token on a PAIRED machine, and a setup
// link that opens nothing. The daemon's side of the switch (the passkey here, the pairing's
// permission there, the audit at both ends) is connect-check.mjs's pair run.
//
//     node test/helpers/connect-settings-check.mjs [web-dir]     one "name <US> want <US> got" row each
//     CONNECT_SHOTS=<dir> node test/helpers/connect-settings-check.mjs   ...and stills there
//
// THE REMOTE SWITCH. With a pairing that lets this machine act on the other (gf.fixture.pairAgents),
// the switch is a switch: a tap asks, then turns it on there, and a second tap turns it off. Without
// it, it is drawn off and dimmed, its line says why before any tap, and a tap opens a sheet naming
// the command that allows it, run on THAT machine, and turns nothing on. A refusal that comes back
// from the other machine opens the same sheet; one that does not answer is a toast. Either way the
// switch goes back to what the list reads.
//   A SETUP LINK THAT OPENS NOTHING. The link is a deep link into the app (a custom scheme here, which
// a headless browser cannot open, so the page stays: an app that is not there, or too old to have a
// Connect screen). After the wait a sheet says so, naming the app; a page that hid in the wait (the
// app came up) gets no sheet. The hide is what a phone does when another app takes the screen:
// `visibilitychange` to hidden, or `pagehide`, sent here by the page's own document.
//
// `web-dir` defaults to this checkout's web/. Every row was watched red against a client with the
// guard it asks about taken out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const SHOTS = process.env.CONNECT_SHOTS || '';
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

const SETUP = 'toolbox://connect/setup?base_url=https%3A%2F%2Ffleet.example.ts.net';
const PHONE = { w: 393, h: 852, touch: true }, DESK = { w: 1440, h: 900, touch: false };

let b = null, srv = null;
const errors = [];
try {
  srv = await serveDir(WEB);
  try {
    b = await wholeApp(launch({ width: 1440, height: 900, scale: 2, mobile: false,
      args: ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'] }));
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { rows.push('#SKIP' + US + 'connected apps in Settings, in a browser' + US + 'no chrome'); done(0); }
    throw e;
  }
  await b.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await b.call('Network.setBypassServiceWorker', { bypass: true });
  // The fixture's app, with its setup link as an app's deep link rather than a web page.
  //   ...and nothing installed to open it, the same on every platform: the link's own navigation is
  // held here (counted, so a row can say the tap reached the link), while the app's handler on it
  // still runs. Left to the browser, the outcome was the platform's. A Mac has no handler for the
  // scheme and leaves the page where it is, which is the case under test. Headless Chrome on Linux
  // handed it to the desktop's opener and stopped answering input: the next touch after the tap got
  // no answer for 60 s, and every row after it was lost.
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const real = window.fetch.bind(window);
    window.fetch = (url, opts) => String(url).includes('/fixtures/connect-apps.json')
      ? real(url, opts).then(r => r.json()).then(j => new Response(JSON.stringify({ ...j, clients: j.clients.map(c => ({ ...c, setup: localStorage.getItem('row.setup') || ${JSON.stringify(SETUP)} })) }), { status: 200 }))
      : real(url, opts);
    window.__heldLinks = 0;
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest && e.target.closest('a[href^="toolbox:"]');
      if (a) { e.preventDefault(); window.__heldLinks++; }
    }, true);` });
  // CONNECT_LATE_FRAME=<ms>: every change of screen is drawn and its first frame held back that
  // long, as on a runner slow to draw it (chat-attach.mjs's SETTINGS_LATE_FRAME).
  if (+process.env.CONNECT_LATE_FRAME) await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const start = Document.prototype.startViewTransition;
    if (start) document.startViewTransition = (update) => start.call(document, async () => { await update(); await new Promise(r => setTimeout(r, ${+process.env.CONNECT_LATE_FRAME})); });` });
  // CONNECT_REDUCED_MOTION=1: the page is asked for less motion, as a macOS runner's Chrome asks
  // (chat-lands-check), so a change of screen is not drawn as one. CONNECT_SLOW_FRAMES=<ms>: every
  // animation frame comes that much late, as on a runner slow to draw.
  if (process.env.CONNECT_REDUCED_MOTION) await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (+process.env.CONNECT_SLOW_FRAMES) await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf(() => setTimeout(() => raf(cb), ${+process.env.CONNECT_SLOW_FRAMES}));` });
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
  let touch = false;
  // A finger on the phone, a mouse at the desk: real input at the middle of what is drawn.
  const press = async (x, y) => {
    if (touch) {
      await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
  };
  const centre = (fn, ...args) => b.evaluate(fn, ...args).catch(() => null);
  // Pressed once it is still: a list that is still settling, or a sheet still on its way in, moves
  // what was measured out from under the press.
  //   ...AND ONCE IT IS WHAT IS UNDER THE POINT (`on`, from elementFromPoint; press.mjs asks the
  // same). Settings arrives by a change of screen, and its new page is in the DOM before the first
  // frame that moves it in: until that frame it stands where its slide starts, a whole screen to
  // the right, perfectly still. Measured with the frame 3 s late: the switch at x=720 in a 393 px
  // screen for 2.5 s, nothing under it, then at 327. Still alone pressed there, the tap went
  // nowhere, and the rows read no sheet: the refusal's [null,null,null] and the Spanish title
  // `undefined` (CONNECT_LATE_FRAME=1500).
  //   ...AND STILL THERE WHEN THE PAGE IS LEFT TO ITSELF. A target below the fold is scrolled to,
  // and a screen just arrived holds its own scroll at the top for a moment (web/ui/history.js
  // restore, SETTLE), putting back any scroll that is not a person's hand. The scroll used to be
  // inside the measure, so both measures of a pair were taken a moment after a scroll of their
  // own, agreed every time, and the press came after the page had taken it back: the switch at
  // y=928 in an 852 px screen, the tap on the bare panel where it had been, and a sheet that
  // never came read as "the tap reached its target and nothing opened".
  // So the measure that agrees is never one that scrolled: `fn(true)` scrolls, `fn(false)` reads,
  // and what is returned when they never agree is the page as it was left, not as it was scrolled.
  //   ...AND ONLY ONCE A FRAME HAS BEEN DRAWN SINCE. The hold runs on animation frames, and on a
  // runner slow to draw, none came in the 120 ms between the two measures: the page had not yet
  // had its turn, both agreed, and the hold's first step put the scroll back just before the
  // press. With reduced motion (a macOS runner's) and every frame 500 ms late, that was the Spanish
  // tap 8 runs in 10, and still 9 in 10 with the scroll taken out of the measure. Two frames: the
  // first runs whatever the page had waiting for a frame, the second comes after it was drawn,
  // which is what a person tapping saw.
  const drawn = () => b.evaluate(() => new Promise((r) => {
    const t = setTimeout(r, 3000, 0);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(0); }));
  })).catch(() => null);
  const steady = async (fn) => {
    let c = await centre(fn, true), again = null;
    for (let i = 0; c && i < 20; i++) {
      await sleep(120);
      await drawn();
      again = await centre(fn, false);
      if (again && again.on && Math.abs(again.x - c.x) < 0.5 && Math.abs(again.y - c.y) < 0.5) return again;
      c = await centre(fn, true);
    }
    return again || c;
  };
  // A tap that could not reach its target is not made, and the first one since settings() says
  // why, for the rows that then read no sheet (noSheet below), rather than a null to puzzle over.
  //   ...and one that was made says where its click went. "The tap reached its target" used to be
  // what a missing sheet was assumed to mean, and under the delay that gives CI's failure it was
  // not true: the click had gone to the panel.
  let missed = '';
  const tapAt = async (fn) => {
    const c = await steady(fn);
    if (!c?.on) { missed ||= c ? `${fn.what} was never under the point: ${c.under} at ${c.x},${c.y}` : `no ${fn.what} on the page`; return false; }
    await b.evaluate(() => {
      window.__tapHit = null;
      addEventListener('click', (e) => {
        const n = document.querySelector('[data-tap]'), x = e.target;
        window.__tapHit = n && n.contains(x) ? '' : x.tagName.toLowerCase() + [...x.classList].map(k => '.' + k).join('');
      }, { capture: true, once: true });
      return null;
    });
    await press(c.x, c.y); await sleep(250);
    const hit = await until(() => (window.__tapHit === null ? null : { at: window.__tapHit }), 3000);
    if (!hit) missed ||= `the tap on ${fn.what} at ${c.x},${c.y} made no click`;
    else if (hit.at) missed ||= `the tap on ${fn.what} at ${c.x},${c.y} landed on ${hit.at}`;
    return !!hit && !hit.at;
  };
  const noSheet = () => `no sheet: ${missed || 'the tap reached its target and nothing opened'}`;
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await sleep(350);     // a sheet's way in is over
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };

  // What the page draws, asked the same way by every row.
  const REMOTE = 'Toolbox · invoices';
  const remote = () => b.evaluate((name) => {
    const row = [...document.querySelectorAll('.connect-app-row')].find(r => r.querySelector('b')?.textContent === name);
    if (!row) return null;
    const input = row.querySelector('.connect-signin input'), i = row.querySelector('.connect-signin .switch i');
    return { meta: row.querySelector('.connect-app-head small')?.textContent || '', checked: input?.checked ?? null,
             dim: input?.getAttribute('aria-disabled') || null, disabled: input?.disabled ?? null,
             opacity: i ? +getComputedStyle(i).opacity : null, line: row.querySelector('.connect-signin small')?.textContent || '' };
  }, REMOTE);
  // Where a target's centre is, whether it is what a press there would reach (the switch's input
  // lies over its drawing, so the switch is the span that holds both), and if not, what is there.
  // It is marked `data-tap`, for tapAt to say whether the click went to it.
  const AT = `const r = el.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const top = document.elementFromPoint(x, y);
    for (const n of document.querySelectorAll('[data-tap]')) if (n !== el) n.removeAttribute('data-tap');
    el.setAttribute('data-tap', '');
    return { x, y, on: el.contains(top), under: top ? top.tagName.toLowerCase() + [...top.classList].map(c => '.' + c).join('') : 'nothing, off the ' + innerWidth + 'x' + innerHeight + ' screen' };`;
  const switchOf = (name) => Object.assign(new Function('scroll', `
    const row = [...document.querySelectorAll('.connect-app-row')].find(r => r.querySelector('b')?.textContent === ${JSON.stringify(name)});
    const el = row?.querySelector('.connect-signin .switch'); if (!el) return null;
    if (scroll) el.scrollIntoView({ block: 'center', behavior: 'instant' }); ${AT}`), { what: `${name}'s switch` });
  const dialog = () => b.evaluate(() => {
    const d = document.querySelector('[role=dialog]');
    return d ? { title: d.getAttribute('aria-label'), text: d.querySelector('.modal-body')?.textContent || '', cmd: d.querySelector('.connect-cmd')?.textContent || '',
                 sheet: d.classList.contains('sheet'), count: document.querySelectorAll('[role=dialog]').length } : null;
  });
  const button = (label) => Object.assign(new Function(`
    const el = [...document.querySelectorAll('[role=dialog] button, .connect-clients a')].find(x => x.textContent.trim() === ${JSON.stringify(label)});
    if (!el) return null; ${AT}`), { what: `"${label}"` });
  const toasts = () => b.evaluate(() => [...document.querySelectorAll('.toast')].map(x => `${x.classList.contains('bad') ? 'bad' : 'good'}: ${x.textContent}`));

  async function settings(size, store) {
    touch = size.touch; missed = '';
    await b.call('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 2, mobile: size.touch });
    await b.call('Emulation.setTouchEmulationEnabled', { enabled: size.touch, ...(size.touch ? { maxTouchPoints: 5 } : {}) });
    await b.call('Page.navigate', { url: base + '/index.html' });
    await sleep(300);
    await b.evaluate((st) => { try { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(st)) localStorage.setItem(k, v); } catch {} return null; }, store);
    await b.call('Page.navigate', { url: base + '/index.html' });
    const up = await until(() => {
      const e = [...document.querySelectorAll('button')].find(x => /^(continue without it|continuar sin eso)/i.test(x.textContent.trim()));
      if (e) e.click();
      return !!document.querySelector('.app .main');
    }, 60000);
    if (!up) throw new Error('the app never came up in a minute');
    await sleep(300);
    await b.evaluate(() => { document.querySelector('.modal .x')?.click(); location.hash = '#/settings'; return null; });
    if (!(await until(() => document.querySelectorAll('.connect-app-row').length > 0, 8000))) throw new Error('Settings drew no connected app');
    await b.evaluate(() => document.fonts.ready.then(() => 0));
    await sleep(300);
  }
  const PAIRED = { 'gf.fixture.paired': 'online' }, ACTS = { ...PAIRED, 'gf.fixture.pairAgents': 'on' };

  for (const size of [PHONE, DESK]) {
    const at = ` (${size.w})`;
    // ── a pairing that lets this machine read the other, not act on it: the default ──
    await settings(size, PAIRED);
    const shut = await remote();
    is(`a paired machine's token is listed, with the machine it is on${at}`, [true, true], [!!shut, / · vm · /.test(shut?.meta || '')]);
    is(`...its switch drawn off and dimmed, still a tap target${at}`, [false, 'true', false, 0.45], [shut?.checked, shut?.dim, shut?.disabled, shut?.opacity]);
    is(`...and its line says why, before any tap${at}`, 'vm lets this machine read, not turn this on. Tap to see where to allow it.', shut?.line);
    await steady(switchOf(REMOTE));
    await shot(`remote-shut-${size.w}`);
    await tapAt(switchOf(REMOTE));
    await until(() => !!document.querySelector('[role=dialog]'), 3000);
    const why = await dialog();
    is(`a tap opens a sheet saying why, and the command that allows it, run on that machine${at}`,
       ['vm does not allow this from here', 'fleet-serve pair --agents on laptop', true, true],
       why ? [why.title, why.cmd, /To allow it, run this on vm/.test(why.text), /at vm itself/.test(why.text)] : noSheet());
    is(`...one sheet, not a confirm to turn it on${at}`, [1, true], [why?.count, !/Turn on/.test(JSON.stringify(await b.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].map(x => x.textContent))))]);
    is(`...and the switch stayed off${at}`, false, (await remote())?.checked);
    await shot(`remote-shut-sheet-${size.w}`);
    await tapAt(button('OK'));
    await until(() => !document.querySelector('[role=dialog]'), 3000);
    is(`its OK closes it${at}`, null, await dialog());

    // ── the pairing lets this machine act on it ──
    await settings(size, ACTS);
    const open = await remote();
    is(`with the pairing's permission, the switch is a switch${at}`, [false, null, false, 1], [open?.checked, open?.dim, open?.disabled, open?.opacity]);
    is(`...and its line is the switch's own${at}`, true, /Toolbox/.test(open?.line || '') && !/lets this machine read/.test(open?.line || ''));
    await steady(switchOf(REMOTE));
    await shot(`remote-open-${size.w}`);
    await tapAt(switchOf(REMOTE));
    await until(() => !!document.querySelector('[role=dialog]'), 3000);
    const asks = await dialog();
    is(`a tap asks first${at}`, 'Approve Toolbox’s sign-in prompt?', asks ? asks.title : noSheet());
    await tapAt(button('Turn on'));
    await until(() => !document.querySelector('[role=dialog]'), 3000);
    await until(() => document.querySelector('.toast') !== null, 3000);
    is(`...then turns it on there${at}`, [true, ['good: On for Toolbox']], [(await remote())?.checked, await toasts()]);
    await sleep(3600);
    await tapAt(switchOf(REMOTE));
    await until(() => document.querySelector('.toast') !== null, 3000);
    is(`...and a second tap turns it off, asking nothing${at}`, [false, null, ['good: Off for Toolbox']], [(await remote())?.checked, await dialog(), await toasts()]);
  }

  // ── what comes back from the other machine (the list read before the answer changed) ──
  touch = true;
  await settings(PHONE, ACTS);
  await b.evaluate(() => { localStorage.removeItem('gf.fixture.pairAgents'); return null; });
  await tapAt(switchOf(REMOTE));
  await until(() => !!document.querySelector('[role=dialog]'), 3000);
  await tapAt(button('Turn on'));
  await until(() => (document.querySelector('[role=dialog]')?.getAttribute('aria-label') || '').includes('does not allow'), 4000);
  const refused = await dialog();
  is('a refusal about the pairing from the other machine opens the same sheet, alone', ['vm does not allow this from here', 'fleet-serve pair --agents on laptop', 1],
     refused ? [refused.title, refused.cmd, refused.count] : noSheet());
  // Opened over the confirm instead of after it, the two would stack for a render, and the confirm's
  // close would hand the focus back to the switch behind the sheet: a keyboard's next Tab is lost.
  is('...and holds the focus, not the switch behind it', true, refused ? await b.evaluate(() => !!document.querySelector('[role=dialog]')?.contains(document.activeElement)) : noSheet());
  const after = await remote();
  is('...and the switch goes back to what the list reads, now drawn shut', [false, 'true', []], refused ? [after?.checked, after?.dim, (await toasts()).filter(x => x.startsWith('bad'))] : noSheet());
  await shot('remote-refused-393');
  await tapAt(button('OK'));

  await settings(PHONE, ACTS);
  await b.evaluate(() => { localStorage.setItem('gf.fixture.paired', 'offline'); return null; });
  await tapAt(switchOf(REMOTE));
  await until(() => !!document.querySelector('[role=dialog]'), 3000);
  await tapAt(button('Turn on'));
  await until(() => document.querySelector('.toast.bad') !== null, 4000);
  // THE ASK IS STILL OPEN WHEN THE TOAST IS: the answer's failure is toasted at once, and the confirm
  // closes after the list is read again. With each read of the list 2.5 s late (a starved runner's
  // fixture reads) the row looked at "no sheet" with the confirm itself still up, every time.
  await until(() => !document.querySelector('[role=dialog]'), 6000);
  is('a machine that does not answer is a toast, and no sheet', [['bad: Could not change it: vm did not answer — the switch is unchanged there'], null],
     [await toasts(), await dialog()]);
  is('...and its switch is not drawn on', true, (await remote())?.checked !== true);
  await shot('remote-offline-393');

  // ── the setup link ──
  await settings(PHONE, {});
  const setup = button('Connect Toolbox');
  is('the page is showing when the link is tapped', 'visible', await b.evaluate(() => document.visibilityState));
  await tapAt(setup);
  await sleep(900);
  is('the tap reached the setup link, and nothing was there to open it', 1, await b.evaluate(() => window.__heldLinks));
  is('a setup link that opens nothing: no sheet before the wait is over', null, await dialog());
  await until(() => !!document.querySelector('[role=dialog]'), 3000);
  const none = await dialog();
  is('...then a sheet says the app did not open its Connect screen, by name', ['Toolbox did not open', true, true, true],
     [none?.title, /Toolbox did not open its Connect screen/.test(none?.text || ''), /older version/.test(none?.text || ''), /Update Toolbox and try again/.test(none?.text || '')]);
  is('...on the same page it was tapped on', true, await b.evaluate(() => location.hash === '#/settings'));
  await shot('setup-none-393');
  await tapAt(button('OK'));
  await until(() => !document.querySelector('[role=dialog]'), 3000);
  // The app came up: the page hid, and came back after.
  await tapAt(setup);
  await b.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    setTimeout(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); }, 400);
    return null;
  });
  await sleep(2800);
  is('a setup link whose app came up (the page hid) shows no sheet', [null, 'visible'], [await dialog(), await b.evaluate(() => document.visibilityState)]);
  await tapAt(setup);
  await b.evaluate(() => { dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); return null; });
  await sleep(2800);
  is('...nor one that left the page', null, await dialog());
  // A second tap starts the wait again rather than adding a second one.
  // BOTH TAPS BY THE PAGE'S OWN CLOCK. The wait is 2 s; two taps made from here, 1.5 s of sleep
  // apart, were really 1.9 s apart (each tap measures its target twice, 120 ms apart, and sleeps
  // 250 ms after), so a runner a little slow put the second after the first's end. By then the
  // first's sheet was up, and what the row reads is whether it was: a sheet at the first tap's
  // end, or the second tap landing on it, whichever the delay happened to do. The page sets both
  // clicks 1 s apart and reads the sheet at 2.3 s, after the first's end and before the second's,
  // so the row cannot be made to fail by the harness being slow. (The click is the page's own:
  // what the row is about is the wait, and the touch is the setup tap's own rows above.)
  const during = await b.evaluate(() => new Promise((done) => {
    const a = [...document.querySelectorAll('.connect-clients a')].find(x => x.textContent.trim() === 'Connect Toolbox');
    if (!a) return done('no setup link');
    a.click();
    setTimeout(() => a.click(), 1000);
    setTimeout(() => done(document.querySelector('[role=dialog]') ? 'a sheet at the first end' : null), 2300);
  }));
  is('a second tap starts the wait again: nothing at the first tap\'s end', null, during);
  await until(() => !!document.querySelector('[role=dialog]'), 3000);
  is('...one sheet at the second\'s', 1, (await dialog())?.count);

  // An address no computer would have taken is not made a button, whoever names it. The app is listed all the same.
  const offered = () => b.evaluate(() => [document.querySelectorAll('.connect-app-row').length > 0, [...document.querySelectorAll('.connect-clients a')].map(a => a.getAttribute('href'))]);
  for (const bad of ['javascript:window.__ran=1', 'JavaScript:window.__ran=1', 'data:text/html,x', 'http://toolbox.example.com/setup', 'https://toolbox.example.com@elsewhere.example/']) {
    await settings(PHONE, { 'row.setup': bad });
    is(`a setup address that is ${bad.slice(0, 40)} has no button`, [true, []], await offered());
  }
  await settings(PHONE, { 'row.setup': 'https://toolbox.example.com/setup?x=1' });
  is('...and a web page that is one has it', [true, ['https://toolbox.example.com/setup?x=1']], await offered());

  // Spanish.
  await settings(PHONE, { ...PAIRED, 'gfw.lang': 'es' });
  await tapAt(switchOf(REMOTE));
  await until(() => !!document.querySelector('[role=dialog]'), 3000);
  const es = await dialog();
  is('the why sheet speaks Spanish', 'vm no lo permite desde aquí', es ? es.title : noSheet());
  is('no page error', [], errors);
} catch (e) {
  is('the run reached its end', 'yes', String((e && e.message) || e).slice(0, 200));
} finally {
  if (b) await b.close().catch(() => {});
  if (srv) await srv.close?.();
}
done(rows.some(r => r.startsWith('the run reached')) ? 1 : 0);
