// SIGN IN TO CLAUDE in the app (web/ui/claude-signin.jsx), on the demo backend in a headless Chrome,
// at a phone's width and a computer's. Claude's own answer about its account, the sign-in the sheet
// opens and the finish it sends are this page's fetches, answered here, so nothing reaches a real
// Claude and every call is counted. What it holds:
//   - opened on a machine where Claude says it is NOT signed in, the sheet is raised by itself, as a
//     sheet, and once: closed with Later, the next open draws nothing;
//   - opened by itself it is offered only that once, so a finger already tapping beside it or where Later or its
//     cross comes does not close it unread: the three wait as an answer does. After a pause each closes it at one
//     tap, Esc closes it at once, and so does the first tap on one the person opened, or once Claude is signed in;
//   - signed in, or not known (no route to ask, the demo), it never opens by itself;
//   - a ghost that needs a sign-in has Sign in to Claude as its one button, where Start was, and it
//     opens the sheet without moving the page under it;
//   - the sheet's code goes to the account sign-in's own finish (fleet_account_login_finish), the
//     field is emptied before anything is awaited, the code is nowhere on the page or in storage
//     after, and once Claude says it is signed in the sheet says the ghost is starting again;
//   - a code Claude refused says so, with Try again;
//   - a sign-in that did not open says why in the person's words, one line per reason the machine
//     gives (lib/ghosts.mjs openSignin), the generic line for anything else, inside the sheet, with
//     Try again, and with nothing in the sheet moving as the line is drawn;
//   - a sign-in finished in the browser Claude opened by itself (no code pasted) is seen, and the
//     sheet says done;
//   - a ghost whose sign-in ran out says so, in the sentence that says what to do, and never that Claude is connected;
//     signing in again is offered there and where the sheet finds Claude signed in already, is begun by that press alone,
//     and is done when the sign-in itself says so: Claude reads signed in before it, during it and after a code it refused.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put
// the screenshots, if anywhere.
import fs from 'node:fs';
import path from 'node:path';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const OFFERED = 'gf.claudeSignin.offered';
const CODE = 'sheet-sentinel-4f1c9a#placeholder-state';
const srv = await serveDir(WEB);
let browser;
try {
  browser = await wholeApp(launch({ width: 390, height: 844, scale: 1, mobile: true }));
  await browser.call('Network.enable'); await browser.call('Network.setBypassServiceWorker', { bypass: true });
  // The sheet's own entrance is a slide; a frame of it half in is not what a person sees for long.
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('gf.base','fixtures');
    const q = new URLSearchParams(location.search);
    window.__account = q.get('account'); window.__calls = []; window.__opens = 0;
    // What was on the screen the FIRST time the device was written down as offered: written again in time hides nothing.
    const put = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === '${OFFERED}') window.__offeredOver ??= document.querySelector('.modal.sheet h2')?.textContent || 'no sheet'; return put.call(this, k, v); };
    if (q.get('lang')) localStorage.setItem('gfw.lang', q.get('lang'));
    // signin=hold: the sign-in never answers (the sheet's "starting"); signin=no-start and the other
    // reasons: refused as the machine refuses, 409 with its reason; signin=other: refused with none.
    const signin = q.get('signin');
    const finishOk = q.get('finish') !== 'fail';
    // While a row's finger taps on, a press that would leave the page goes nowhere: only the sheet hears it.
    for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend', 'mousedown', 'mouseup', 'click'])
      addEventListener(type, (e) => { if (window.__drum && !e.target.closest?.('.scrim')) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
    const real = window.fetch.bind(window);
    const json = (v, ms = 0) => new Promise(res => setTimeout(() => res(new Response(JSON.stringify(v), { status: 200 })), ms));
    window.fetch = (url, opts) => {
      const u = String(url);
      if (u.includes('/fixtures/claude-account.json')) {
        window.__asked = (window.__asked || 0) + 1;
        // hold=1: the answer that raises the sheet comes when the row says so (window.__go).
        if (q.get('hold') && !window.__go) return new Promise(res => { window.__raise = () => { window.__go = true; res(window.fetch(url, opts)); }; });
        return json({ signedIn: window.__account === 'true' ? true : window.__account === 'false' ? false : null, waiting: [], ...(window.__renewed ? { renewed: window.__renewed } : {}) });
      }
      if (u.includes('/fixtures/claude-signin.json')) {
        const again = u.includes('again=1');
        window.__opens++; if (again) window.__agains = (window.__agains || 0) + 1;
        // A machine whose Claude reads signed in answers that, unless it was asked for again in so many words.
        if (!again && window.__account === 'true') return json({ signedIn: true });
        if (again && q.get('off') && window.__agains === 1) return Promise.reject(Object.assign(new Error('off'), { name: 'NotAllowedError' }));
        if (signin === 'hold') return new Promise(() => {});
        if (signin) return new Promise(res => setTimeout(() => res(new Response(JSON.stringify({ ok: false,
          text: 'Claude is up, but not on a sign-in screen. Claude is showing: at its prompt (Claude Code 2.1.332)',
          ...(signin === 'other' ? {} : { reason: signin }) }), { status: 409 })), 600));
        return json({ signedIn: false, id: '0123abcd', url: 'https://claude.com/cai/oauth/authorize?code=true&state=placeholder-state&code_challenge=placeholder',
          expires: Date.now() + 600000, project: 'ghosts', session: 'claude_signin', ...(q.get('other') ? { otherSignin: true } : {}), ...(again ? { renewed: window.__renewed || 0 } : {}) }, 400);
      }
      if (u.includes('/fixtures/ghosts.json'))
        return real(url, opts).then(r => r.json()).then(j => {
          const base = j.ghosts.find(g => g.slug === 'amber-otter');
          j.ghosts = [...j.ghosts, { ...base, name: 'Pale Finch', slug: 'pale-finch', color: 'teal', routines: [], status: 'signin', card: q.get('up') ? { ...base.card, name: 'pale-finch', status: 'need-you' } : null,
            msg: '', role: 'Sorts the mail every morning.', about: 'Sorts the mail',
            ...(q.get('ran') ? { signin: { at: 1798300000, why: 'Claude account sign-in ran out', ran: true } } : {}) }];
          return new Response(JSON.stringify(j), { status: 200 });
        });
      if (u.includes('/api/verb')) {
        const b = JSON.parse(opts.body), h = opts.headers || {};
        window.__calls.push({ tool: b.tool, project: b.args.project, id: b.args.id, code: b.args.code === ${JSON.stringify(CODE)},
          assertion: !!(h['X-Fleet-Assertion'] || h['x-fleet-assertion']) });
        if (finishOk) window.__account = 'true';
        // slow=1: the code was taken, and the machine has not read the sign-in's own word yet (window.__renewed, set by the row).
        if (finishOk && !q.get('slow')) window.__renewed = (window.__renewed || 0) + 1000;
        return json({ ok: finishOk, text: finishOk ? 'signed in' : 'the code was refused' }, 250);
      }
      return real(url, opts);
    };` });
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const until = async (fn, n = 60, ...args) => { for (let i = 0; i < n; i++) { if (await browser.evaluate(fn, ...args)) return true; await sleep(100); } return false; };
  // A reload, not a navigation to the same address: that is only a change of hash, and the page
  // the last row left would answer for this one.
  // Past the demo's lock, as every fixture page is, and on to the ghosts themselves: a row that
  // asks what did NOT open is only worth something on a page where the sheet's host is mounted.
  // In either language: the Spanish rows open the page in Spanish.
  const unlock = () => until((words) => {
    const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === words[0] || b.textContent.trim() === words[1]); if (b) b.click();
    return !!document.querySelector('.ghosts-split');
  }, 80, [en['lock.bypass'], es['lock.bypass']]);
  const reload = async () => { await browser.call('Page.reload', { ignoreCache: true }); await sleep(300); await until(() => document.readyState === 'complete'); return unlock(); };
  const open = async (query, hash, { offered = false } = {}) => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank?${query}` });
    await until(() => document.readyState === 'complete');
    await browser.evaluate((k, o) => { for (const key of Object.keys(localStorage)) if (key !== 'gf.base') localStorage.removeItem(key); if (o) localStorage.setItem(k, '1'); }, OFFERED, offered);
    await browser.call('Page.navigate', { url: `${srv.base}/?${query}#${hash}` });
    await sleep(300);
    return unlock();
  };
  const sheet = () => browser.evaluate(() => {
    const m = document.querySelector('.modal.sheet');
    return m ? { title: m.querySelector('h2')?.textContent || '', inScrim: !!m.closest('.sheet-scrim'), text: m.textContent } : null;
  });

  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    await sleep(300);

    // ── the first open, where Claude is not signed in ──
    await open('account=false', '/ghosts');
    const first = await until(async () => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80) && await sheet();
    is(`${width}: signed out, the first open raises Sign in to Claude by itself, as a sheet`, ['Sign in to Claude', true], [first?.title, first?.inScrim]);
    const read = await browser.evaluate((k) => {
      const m = document.querySelector('.modal.sheet');
      const a = m?.querySelector('.cs-steps a.btn');
      return { lead: m?.querySelector('.cs > p')?.textContent, plan: /paid Claude plan: Pro, Max, Ultra, Team or Enterprise/.test(m?.textContent || ''),
        steps: [...(m?.querySelectorAll('.cs-steps > li h3') || [])].map(h => h.textContent), href: a?.href, target: a?.target, rel: a?.rel,
        later: [...(m?.querySelectorAll('button') || [])].some(b => b.textContent.trim() === 'Later'), offered: localStorage.getItem(k),
        overflow: m ? m.getBoundingClientRect().right > innerWidth + 1 : null };
    }, OFFERED);
    is(`${width}: ...it says why, which plan it needs, and the three steps in words`,
       ['Your ghosts run on Claude. Sign in once on this computer, and they can start working.', true, ['Open Claude', 'Copy the code it shows', 'Paste it here']],
       [read.lead, read.plan, read.steps]);
    is(`${width}: ...Open is Claude's own page, in a new tab, and Later puts it off`,
       [true, '_blank', true, true, false], [/^https:\/\/claude\.com\/cai\/oauth\/authorize\?/.test(read.href || ''), read.target, /noopener/.test(read.rel || ''), read.later, read.overflow]);
    await shot(`${width}-first-open`);
    is(`${width}: ...and it is written down as offered on this device, once it is on the screen and not before`, ['1', 'Sign in to Claude'], [read.offered, await browser.evaluate(() => window.__offeredOver)]);
    await until(() => [...document.querySelectorAll('.modal.sheet button')].some(b => b.textContent.trim() === 'Later' && b.getAttribute('aria-disabled') !== 'true'));
    await browser.evaluate(() => [...document.querySelectorAll('.modal.sheet button')].find(b => b.textContent.trim() === 'Later').click());
    await sleep(400);
    is(`${width}: Later closes it`, null, await sheet());
    const drawn = await reload();
    await sleep(2500);
    is(`${width}: ...and the next open, ghosts drawn, does not raise it again or even ask`, [true, null, 0, 0],
       [drawn, await sheet(), await browser.evaluate(() => window.__opens), await browser.evaluate(() => window.__asked || 0)]);

    // ── it opens under a finger that is already tapping ──
    const touch = width === 390, SHEET = 'Sign in to Claude', up = () => until(() => !!document.querySelector('.modal.sheet'), 80);
    const tap = async (p) => {
      if (touch) { await browser.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }); await browser.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
      else for (const type of ['mousePressed', 'mouseReleased']) await browser.call('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    const spot = (which) => browser.evaluate((w) => {
      const m = document.querySelector('.modal.sheet'), n = w === 'cross' ? m?.querySelector('header .x') : [...(m?.querySelectorAll('footer button') || [])].find(b => b.textContent.trim() === 'Later');
      const r = n?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }, which);
    const live = () => until(() => { const m = document.querySelector('.modal.sheet'); return !!m && ![...m.querySelectorAll('header .x, footer button')].some(b => b.getAttribute('aria-disabled') === 'true'); });
    const offer = async () => { await open('account=false&hold=1', '/ghosts'); await until(() => !!window.__raise); await sleep(200); };
    const raised = async () => { await offer(); await browser.evaluate(() => window.__raise()); await up(); };
    if (touch) await browser.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await raised(); await sleep(600);
    const SPOTS = { 'beside it': { x: 40, y: 40 }, 'where Later comes': await spot('later'), 'where its cross comes': await spot('cross') };
    for (const [where, p] of Object.entries(SPOTS)) {
      await offer(); await browser.evaluate(() => { window.__drum = true; });
      for (let i = 0; i < 45; i++) { const t0 = Date.now(); if (i === 15) await browser.evaluate(() => window.__raise()); await tap(p); await sleep(Math.max(0, 65 - (Date.now() - t0))); }
      is(`${width}: it comes up by itself under a finger tapping ${where}: 45 taps leave it there`, SHEET, (await sheet())?.title ?? 'closed');
      if (where === 'where Later comes') await shot(`${width}-first-open-waiting`);
      await browser.evaluate(() => { window.__drum = false; });
      if (await sheet()) { await live(); await tap(p); await sleep(300); }
      is(`${width}: ...and one tap there after a pause closes it`, null, await sheet());
    }
    await raised();
    for (const type of ['keyDown', 'keyUp']) await browser.call('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
    is(`${width}: ...Esc closes it at once`, null, await sheet());
    await raised(); await browser.evaluate(() => { window.__account = 'true'; });
    const signed = await until(() => /signed in/.test(document.querySelector('.modal.sheet .cs-ok')?.textContent || ''), 120);
    await tap(SPOTS['beside it']); await sleep(300);
    is(`${width}: ...and once Claude is signed in, the first tap beside it closes it`, [true, null], [signed, await sheet()]);
    await open('account=false', '/ghosts/pale-finch', { offered: true });
    await until(() => [...document.querySelectorAll('.ghost-stopped button')].some(b => b.textContent.trim() === 'Sign in to Claude'), 80);
    await browser.evaluate(() => { window.__openedAt = performance.now(); [...document.querySelectorAll('.ghost-stopped button')].find(b => b.textContent.trim() === 'Sign in to Claude').click(); });
    await up(); await tap(SPOTS['beside it']);
    const soon = await browser.evaluate(() => performance.now() - window.__openedAt); await sleep(300);
    is(`${width}: one the person opened closes at the first tap, within 0.7 s of opening`, [true, null], [soon < 700 ? true : `${Math.round(soon)} ms`, await sheet()]);
    if (touch) await browser.call('Emulation.setTouchEmulationEnabled', { enabled: false });

    // ── signed in, or not known: never by itself ──
    for (const [account, label] of [['true', 'signed in'], ['null', 'not known']]) {
      const shown = await open(`account=${account}`, '/ghosts');
      await sleep(2500);
      is(`${width}: ${label}, the first open asks, raises nothing, and writes nothing down`, [true, 1, null, 0, null],
         [shown, await browser.evaluate(() => window.__asked || 0), await sheet(), await browser.evaluate(() => window.__opens), await browser.evaluate((k) => localStorage.getItem(k), OFFERED)]);
    }

    // ── a ghost that needs the sign-in ──
    await open('account=false', '/ghosts/pale-finch', { offered: true });
    const btn = await until(() => [...document.querySelectorAll('.ghost-stopped button')].some(b => b.textContent.trim() === 'Sign in to Claude'), 80);
    const box = await browser.evaluate(() => {
      const s = document.querySelector('.ghost-stopped');
      const bs = [...(s?.querySelectorAll('button') || [])];
      return { status: document.querySelector('.ghost-head .ghost-st')?.textContent, buttons: bs.map(b => [b.textContent.trim(), b.classList.contains('primary')]),
        hint: s?.querySelector('p.muted')?.textContent, top: Math.round(s?.getBoundingClientRect().top || 0) };
    });
    is(`${width}: a ghost that needs a sign-in has Sign in to Claude as its one button, where Start was`,
       [true, 'Needs sign-in', [['Sign in to Claude', true]], en['claudeSignin.hint']],
       [btn, box.status, box.buttons, box.hint]);
    await shot(`${width}-ghost-needs-signin`);
    await browser.evaluate(() => [...document.querySelectorAll('.ghost-stopped button')].find(b => b.textContent.trim() === 'Sign in to Claude').click());
    await shot(`${width}-sheet-starting`);
    const ready = await until(() => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80);
    const opened = await sheet();
    is(`${width}: ...it opens the sheet, naming the ghost, over a page that did not move`,
       [true, 'Sign in to Claude', true, true, box.top],
       [ready, opened?.title, opened?.inScrim, /Pale Finch runs on Claude, and Claude isn't signed in on this computer yet\./.test(opened?.text || ''),
        await browser.evaluate(() => Math.round(document.querySelector('.ghost-stopped')?.getBoundingClientRect().top || 0))]);
    is(`${width}: ...with one sign-in opened for it`, 1, await browser.evaluate(() => window.__opens));
    const now = () => browser.evaluate(() => [...document.querySelectorAll('.modal.sheet .cs-steps > li')].map(li => li.className));
    is(`${width}: ...step one is the one to do, and the paste waits`, [['now', 'todo', 'todo'], true],
       [await now(), await browser.evaluate(() => document.querySelector('.modal.sheet .cs-paste button').disabled)]);
    await shot(`${width}-sheet-step1`);
    // Open, without leaving: the link's own click, its navigation held back.
    await browser.evaluate(() => { const a = document.querySelector('.modal.sheet .cs-steps a.btn'); a.addEventListener('click', e => e.preventDefault(), { once: true }); a.click(); });
    await sleep(200);
    is(`${width}: once Claude is opened, the paste is the step to do`, [['done', 'done', 'now'], 'Open it again'],
       [await now(), await browser.evaluate(() => document.querySelector('.modal.sheet .cs-steps a.btn')?.textContent)]);
    await browser.evaluate((code) => { const i = document.querySelector('.modal.sheet .cs-paste input'); i.focus(); i.value = code; i.dispatchEvent(new Event('input', { bubbles: true })); }, CODE);
    await sleep(150);
    await shot(`${width}-sheet-step3`);
    await browser.evaluate(() => document.querySelector('.modal.sheet .cs-paste button').click());
    is(`${width}: Finish empties the field before anything is awaited`, '', await browser.evaluate(() => document.querySelector('.modal.sheet .cs-paste input')?.value));
    await shot(`${width}-sheet-checking`);
    const done = await until(() => /Claude is signed in\. Pale Finch is starting again\./.test(document.querySelector('.modal.sheet .cs-status')?.textContent || ''), 80);
    const call = await browser.evaluate(() => window.__calls.at(-1));
    is(`${width}: ...the code goes to the account sign-in's own finish, for the sheet's sign-in, once`,
       [{ tool: 'fleet_account_login_finish', project: 'ghosts', id: '0123abcd', code: true }, 1],
       [call ? { tool: call.tool, project: call.project, id: call.id, code: call.code } : null, await browser.evaluate(() => window.__calls.length)]);
    is(`${width}: ...and once Claude says it is signed in, the sheet says the ghost is starting again, with Done`,
       [true, [['done', 'done', 'done']], true],
       [done, [await now()], await browser.evaluate(() => [...document.querySelectorAll('.modal.sheet footer button')].map(b => b.textContent.trim()).join() === 'Done')]);
    await shot(`${width}-sheet-done`);
    is(`${width}: the code is nowhere on the page or in storage`, false, await browser.evaluate((c) =>
      document.body.innerHTML.includes(c) || JSON.stringify(localStorage).includes(c) || JSON.stringify(sessionStorage).includes(c), CODE));

    // ── a code Claude refused ──
    await open('account=false&finish=fail', '/ghosts/pale-finch', { offered: true });
    await until(() => [...document.querySelectorAll('.ghost-stopped button')].some(b => b.textContent.trim() === 'Sign in to Claude'), 80);
    await browser.evaluate(() => [...document.querySelectorAll('.ghost-stopped button')].find(b => b.textContent.trim() === 'Sign in to Claude').click());
    await until(() => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80);
    await browser.evaluate((code) => { const i = document.querySelector('.modal.sheet .cs-paste input'); i.value = code; i.dispatchEvent(new Event('input', { bubbles: true })); }, CODE);
    await sleep(100);
    await browser.evaluate(() => document.querySelector('.modal.sheet .cs-paste button').click());
    const refused = await until(() => /That code didn't work/.test(document.querySelector('.modal.sheet .cs-status')?.textContent || ''), 80);
    is(`${width}: a refused code says so, with Try again`, [true, true],
       [refused, await browser.evaluate(() => [...document.querySelectorAll('.modal.sheet footer button')].some(b => b.textContent.trim() === 'Try again'))]);
    await shot(`${width}-sheet-refused`);

    // ── a sign-in that did not open, by reason, in Spanish ──
    // Where the sheet's footer and its top sit while it starts is where they sit once it fails: the
    // status keeps two lines from the start, so a reason that takes both moves nothing.
    const place = () => browser.evaluate(() => {
      const m = document.querySelector('.modal.sheet'), f = m?.querySelector('footer');
      return [Math.round(m?.getBoundingClientRect().top || 0), Math.round(f?.getBoundingClientRect().top || 0)];
    });
    const press = async (label) => {
      await until((l) => [...document.querySelectorAll('.ghost-stopped button')].some(b => b.textContent.trim() === l), 80, label);
      await browser.evaluate((l) => [...document.querySelectorAll('.ghost-stopped button')].find(b => b.textContent.trim() === l).click(), label);
    };
    const raise = async (query) => {
      await open(`account=false&lang=es&${query}`, '/ghosts/pale-finch', { offered: true });
      await press(es['claudeSignin.btn']);
      return until(() => !!document.querySelector('.modal.sheet .cs-status'), 40);
    };
    await raise('signin=hold');
    await sleep(300);
    const holding = await browser.evaluate(() => ({ status: document.querySelector('.modal.sheet .cs-status')?.textContent,
      bar: !!document.querySelector('.modal.sheet .cs-status .cs-wait') }));
    is(`${width}: while Claude starts, the sheet says so in Spanish, with its bar`, [es['claudeSignin.starting'], true], [holding.status, holding.bar]);
    await shot(`${width}-es-starting`);
    const before0 = await place();
    for (const [reason, key] of [['no-start', 'failedStart'], ['other-screen', 'failedScreen'], ['elsewhere', 'failedElsewhere'], ['slow', 'failedSlow'], ['other', 'failedOpen']]) {
      await raise(`signin=${reason}`);
      const before = await place();
      const said = await until(() => document.querySelector('.modal.sheet .cs-status.err'), 60);
      const got = await browser.evaluate(() => ({ status: document.querySelector('.modal.sheet .cs-status')?.textContent,
        footer: [...document.querySelectorAll('.modal.sheet footer button')].map(b => [b.textContent.trim(), b.classList.contains('primary')]) }));
      is(`${width}: refused as ${reason}, the sheet says ${key} in Spanish, inside the sheet, with Volver a intentar`,
         [true, es[`claudeSignin.${key}`], [['Más tarde', false], ['Volver a intentar', true]], before],
         [!!said, got.status, got.footer, await place()]);
      await shot(`${width}-es-failed-${reason}`);
    }
    is('the Spanish reasons say «agregar», never «añadir», and no machine words', [], Object.entries(es)
      .filter(([k, v]) => k.startsWith('claudeSignin.failed') && /añad|409|pane|tmux|session/i.test(v)).map(([k]) => k));
    // The same line in English, from the same reason.
    await open('account=false&signin=slow', '/ghosts/pale-finch', { offered: true });
    await press(en['claudeSignin.btn']);
    await until(() => document.querySelector('.modal.sheet .cs-status.err'), 60);
    is(`${width}: ...and in English, from the same reason`, en['claudeSignin.failedSlow'],
       await browser.evaluate(() => document.querySelector('.modal.sheet .cs-status')?.textContent));

    // ── a Mac whose plain claude is signed in, and its ghosts' is not: the sheet says why it asks ──
    await raise('other=1');
    await until(() => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80);
    const own = await browser.evaluate(() => document.querySelector('.modal.sheet .cs-status')?.textContent);
    is(`${width}: a Mac signed in with a plain claude is told its ghosts need their own sign-in, where the status goes`,
       [es['claudeSignin.ownSignin'], before0], [own, await place()]);
    await shot(`${width}-es-code-own-signin`);

    // ── signed in in the browser Claude opened by itself: no code, and the sheet still says done ──
    await raise('');
    await until(() => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80);
    await shot(`${width}-es-code`);
    await browser.evaluate(() => { window.__account = 'true'; });
    const elsewhere = await until(() => document.querySelector('.modal.sheet .cs-status.cs-ok'), 100);
    is(`${width}: a sign-in finished in Claude's own browser, no code pasted, is seen and the sheet says done`,
       [true, 0, 'Listo'], [!!elsewhere, await browser.evaluate(() => window.__calls.length),
        await browser.evaluate(() => [...document.querySelectorAll('.modal.sheet footer button')].map(b => b.textContent.trim()).join())]);
    await shot(`${width}-es-done-elsewhere`);

    // ── a sign-in that ran out, which Claude still counts as one ──
    const word = (k) => ({ en: en[k], es: es[k] });
    const foot = () => browser.evaluate(() => [...document.querySelectorAll('.modal.sheet footer button')].map(b => [b.textContent.trim(), b.classList.contains('primary')]));
    const status = () => browser.evaluate(() => document.querySelector('.modal.sheet .cs-status')?.textContent || '');
    const footPress = (label) => browser.evaluate((l) => [...document.querySelectorAll('.modal.sheet footer button')].find(b => b.textContent.trim() === l)?.click(), label);
    // Where the page to open will be: the first step's own button.
    const offers = (label) => until((l) => document.querySelector('.modal.sheet .cs-steps .cs-act button.primary')?.textContent.trim() === l, 60, label);
    const stepPress = () => browser.evaluate(() => document.querySelector('.modal.sheet .cs-steps .cs-act button.primary')?.click());
    const seenWhole = () => browser.evaluate(() => { const at = (e) => { const r = e?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; };
      return [at(document.querySelector('.modal.sheet .cs > p')), at(document.querySelector('.modal.sheet .cs-steps .cs-act button.primary'))]; });
    const paste = async () => {
      await browser.evaluate((code) => { const i = document.querySelector('.modal.sheet .cs-paste input'); i.value = code; i.dispatchEvent(new Event('input', { bubbles: true })); }, CODE);
      await sleep(100);
      await browser.evaluate(() => document.querySelector('.modal.sheet .cs-paste button').click());
    };
    const linked = () => until(() => !!document.querySelector('.modal.sheet .cs-steps a.btn'), 80);
    for (const lang of ['en', 'es']) {
      const w = (k) => word(k)[lang];
      await open(`account=true&ran=1&off=1&lang=${lang}`, '/ghosts/pale-finch', { offered: true });
      const there = await until((l) => [...document.querySelectorAll('.ghost-stopped button')].some(b => b.textContent.trim() === l), 80, w('claudeSignin.renew'));
      is(`${width} ${lang}: a ghost whose sign-in ran out says so and what to do, with Sign in again as its one button`,
         [true, w('claudeSignin.ran'), [w('claudeSignin.renew')]],
         [there, await browser.evaluate(() => document.querySelector('.ghost-stopped p')?.textContent), await browser.evaluate(() => [...document.querySelectorAll('.ghost-stopped button')].map(b => b.textContent.trim()))]);
      await shot(`${width}-${lang}-ran-ghost`);
      await press(w('claudeSignin.renew'));
      const offered = await offers(w('claudeSignin.renew'));
      is(`${width} ${lang}: ...its sheet says the same, never that Claude is signed in, and has begun nothing`,
         [true, w('claudeSignin.ran'), '', [[w('claudeSignin.later'), false]], ['now', 'todo', 'todo'], 0],
         [offered, await browser.evaluate(() => document.querySelector('.modal.sheet .cs > p')?.textContent), await status(), await foot(), await now(), await browser.evaluate(() => window.__agains || 0)]);
      await shot(`${width}-${lang}-ran-sheet`);
      if (width === 390) {
        await browser.call('Emulation.setDeviceMetricsOverride', { width: 375, height: 667, deviceScaleFactor: 1, mobile: true }); await sleep(300);
        is(`${width} ${lang}: ...on the smallest phone too, why and its button are on the screen together`, [true, true], await seenWhole());
        await shot(`375-${lang}-ran-sheet`);
        await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true }); await sleep(300);
      }
      await stepPress(); await sleep(700);
      is(`${width} ${lang}: ...a passkey called off leaves it as it was`, [true, [[w('claudeSignin.later'), false]], ''], [await offers(w('claudeSignin.renew')), await foot(), await status()]);
      await stepPress();
      is(`${width} ${lang}: ...pressed, Claude's page is there to open, asked for again in so many words`, [true, 2], [await linked(), await browser.evaluate(() => window.__agains)]);
      await sleep(4600);
      is(`${width} ${lang}: ...and Claude reading signed in is not taken for it`, ['now', 'todo', 'todo'], await now());
      await paste();
      const ok = await until(() => document.querySelector('.modal.sheet .cs-status.cs-ok'), 80);
      is(`${width} ${lang}: ...a code it takes is done, with the ghost starting again`, [true, w('claudeSignin.doneGhost').replace('{name}', 'Pale Finch'), [[w('claudeSignin.doneBtn'), true]]], [!!ok, await status(), await foot()]);
    }
    // A code it refused, over a sign-in Claude goes on calling one.
    await open('account=true&ran=1&finish=fail', '/ghosts/pale-finch', { offered: true });
    await press(en['claudeSignin.renew']); await offers(en['claudeSignin.renew']);
    await stepPress(); await linked(); await paste();
    const no = await until(() => document.querySelector('.modal.sheet .cs-status.err'), 80);
    await sleep(4600);
    is(`${width}: a refused code is refused, though Claude still says signed in, then and later`, [true, en['claudeSignin.failedCode']], [!!no, await status()]);
    await footPress(en['claudeSignin.again']);
    is(`${width}: ...and Try again asks for it again, not whether Claude is signed in`, [true, 2], [await linked(), await browser.evaluate(() => window.__agains)]);
    // Taken, and heard of late: not done until the machine has read it.
    await open('account=true&ran=1&slow=1', '/ghosts/pale-finch', { offered: true });
    await press(en['claudeSignin.renew']); await offers(en['claudeSignin.renew']);
    await browser.evaluate(() => { window.__renewed = 500; });
    await stepPress(); await linked(); await paste(); await sleep(2500);
    const waits = await status();
    await browser.evaluate(() => { window.__renewed = 900; });
    const heard = await until(() => document.querySelector('.modal.sheet .cs-status.cs-ok'), 80);
    is(`${width}: a sign-in made before this one is not taken for it: it checks until the machine says there is a new one`, [en['claudeSignin.checking'], true], [waits, !!heard]);
    // NOT RUN OUT, AND SIGNED IN: the sheet says so as it did, and signing in again is there for whoever wants another account.
    await open('account=true', '/ghosts/pale-finch', { offered: true });
    await press(en['claudeSignin.btn']); await until(() => document.querySelector('.modal.sheet .cs-status.cs-ok'), 60);
    is(`${width}: signed in already, it says so, with Sign in again beside Done and nothing begun`,
       [en['claudeSignin.already'], [[en['claudeSignin.renew'], false], [en['claudeSignin.doneBtn'], true]], 0], [await status(), await foot(), await browser.evaluate(() => window.__agains || 0)]);
    await shot(`${width}-already`);
  }
  // ITS STATE IS NEVER CUT, on the smallest phones: with its session up the ghost's one control is a link beside the state
  // in the header, and in Spanish the two were wider than the row. What does not fit beside it goes under it, whole too.
  for (const width of [375, 320]) for (const lang of ['en', 'es']) for (const ran of [false, true]) {
    const W = lang === 'es' ? es : en;
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height: 667, deviceScaleFactor: 2, mobile: true });
    await open(`account=false&up=1&lang=${lang}${ran ? '&ran=1' : ''}`, '/ghosts/pale-finch', { offered: true });
    await until(() => !!document.querySelector('.ghost-head .ghost-turn'), 80);
    const head = await browser.evaluate(() => {
      const box = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect(); };
      const st = document.querySelector('.ghost-head .ghost-st'), go = document.querySelector('.ghost-head .ghost-turn'), room = document.querySelector('.ghost-head-text').getBoundingClientRect(), a = box(st), b = box(go), h = document.querySelector('.ghost-head').getBoundingClientRect();
      const inside = (x) => x.left >= room.left - 0.5 && x.right <= room.right + 0.5 && x.top >= h.top && x.bottom <= h.bottom;
      return { words: [st.textContent, go.textContent], whole: [inside(a) && st.scrollWidth <= st.clientWidth, inside(b)], apart: b.left >= a.right || b.top >= a.bottom - 1, beside: b.top < a.bottom - 1, note: [Math.round(room.width), Math.round(a.width), Math.round(b.width), b.top >= a.bottom - 1 ? 'under' : 'beside'].join(' ') };
    });
    if (shots) console.error(`${width} ${lang}${ran ? ' ran' : ''}: ${head.note}`);
    is(`${width} ${lang}${ran ? ', a sign-in that ran out' : ''}: the state and its link are both read whole, and neither lies over the other`,
       [[W['ghosts.needsSignin'], W[ran ? 'claudeSignin.renew' : 'claudeSignin.btn']], [true, true], true], [head.words, head.whole, head.apart]);
    // The short words are short enough for one row on a phone of 375, where the header is as low as it was.
    if (width === 375 && !ran) is(`375 ${lang}: ...on one row`, true, head.beside);
    await shot(`${width}-${lang}-head${ran ? '-ran' : ''}`);
  }
} catch (e) { console.error(e.stack); process.exitCode = 1; }
finally { if (browser) await browser.close(); await new Promise(r => (srv.close(), r())); console.log(rows.join('\n')); }
