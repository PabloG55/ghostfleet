// USE A BROWSER AND SIGN-INS, as the owner sees them (web/ui/ghost-logins.jsx, docs/ghosts/browser.md
// §8–9): the demo backend in a headless Chrome at a phone's width, every verb answered by the
// fixture (web/api.js `logins`), so nothing reaches a ghost, a password manager or a phone. What it
// holds, the way test/helpers/secret-screen.mjs holds the secrets screen:
//   - every sheet these screens open is a sheet over the one it came from (Modal `over`), never a
//     part of the page that grows, and the switch moves no row under it;
//   - en and es carry the same keys, and every word these sheets use is in both;
//   - a password typed into a sign-in is read by Save and nowhere else: after the save the box is
//     empty, and the value is in no storage, no fixture call log, no toast and nowhere on the page;
//   - a key for the iPhone is shown once: in its sheet, and gone with the sheet;
//   - the ghost's ask for its browser is two answers in the owner's language, with no box;
//   - however deep the sheets go, the page is dimmed as two sheets dim it and each sheet under the
//     top one is dimmed once (ui.css, the modal), so five deep is not a black hole;
//   - every hint in the sign-in sheet fits its box at a phone's width, in en and in es.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots, if anywhere (each taken dark and light).
import fs from 'node:fs';
import path from 'node:path';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const fill = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : `{${k}}`));
// Typed into the boxes, then looked for everywhere a value must not be.
const PASSWORD = 'pw-sentinel-7c41e2#placeholder';
const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBV';
const PASSWORD2 = 'pw-sentinel-second-93ad0b#placeholder';

// ── the words, read from the files themselves ──
const enKeys = Object.keys(en).sort(), esKeys = Object.keys(es).sort();
is('en and es carry the same keys', [], [...enKeys.filter(k => !(k in es)).map(k => `es lacks ${k}`), ...esKeys.filter(k => !(k in en)).map(k => `en lacks ${k}`)]);
{
  const src = fs.readFileSync(path.join(ROOT, 'web/ui/ghost-logins.jsx'), 'utf8');
  const used = new Set([...src.matchAll(/\bt\(\s*'([^']+)'/g)].map(m => m[1]));
  // The keys the sheets build from a value: each family, every member.
  const fam = (pre, xs, post = '') => xs.forEach(x => used.add(`${pre}${x}${post}`));
  fam('ghosts.code.', ['none', 'totp', 'email', 'sms']);
  fam('ghosts.browser.mode.', ['stopped', 'headless', 'visible', 'view']);
  for (const m of ['1password', 'bitwarden']) { fam(`ghosts.signin.ref.${m}`, ['', '.hint', '.bad']); used.add(`ghosts.source.lead.${m}`); }
  fam('ghosts.signin.need.', ['password', 'seed', 'imap']);
  fam('ghosts.source.field.', ['token', 'clientid', 'clientsecret', 'password']);
  fam('ghosts.sms.step', [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const missing = [...used].filter(k => !(k in en) || !(k in es)).sort();
  is(`every word the browser and sign-in sheets use (${used.size}) is in both languages`, [], missing);
}

const srv = await serveDir(WEB);
let browser;
const titles = [];   // every sheet reached: [title, a sheet, in a scrim, over another]
try {
  browser = await launch({ width: 390, height: 844, scale: 1, mobile: true });
  await browser.call('Network.enable'); await browser.call('Network.setBypassServiceWorker', { bypass: true });
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('gf.base','fixtures');
    const q = new URLSearchParams(location.search);
    if (q.get('lang')) localStorage.setItem('gfw.lang', q.get('lang'));
    const real = window.fetch.bind(window);
    window.fetch = (url, opts) => {
      const u = String(url);
      if (u.includes('/fixtures/ghosts.json') && (q.get('display') || q.get('here') || q.get('ask') || q.get('holds')))
        return real(url, opts).then(r => r.json()).then(j => {
          if (q.get('display') === '0') j.browser_display = false;
          if (q.get('here') === 'none') j.browser_here = 'none';
          if (q.get('ask') === '1') {
            const g = j.ghosts.find(x => x.slug === 'steady-heron');
            g.asks = [{ id: 'b1', at: Math.floor(Date.now() / 1000) - 30, q: 'The portal wants a picture puzzle solved. Can you look?', browser: true,
                        choices: ['Show the browser', 'Not now'] }];
          }
          if (q.get('holds') === '1') {
            // Presses held for what they do past their own words, as lib/ghost-guard.mjs actOf hands
            // them over: a write the page sent to its own site, Enter that presses "Pay now", and a
            // write to another site.
            const g = j.ghosts.find(x => x.slug === 'steady-heron'), now = Math.floor(Date.now() / 1000), O = 'https://portal.example.com';
            const act = (more) => ({ kind: 'browser', origin: O, role: 'button', via: 'click', action: 'click', ...more });
            g.holds = [
              { id: 'w1', at: now - 90, tool: 'mcp__ghost-browser__click', state: null, acts: [act({ reasons: ['submit'], name: 'Confirm transfer', sent: { method: 'POST', host: 'portal.example.com', path: '/transfer-do' } })] },
              { id: 'w2', at: now - 60, tool: 'mcp__ghost-browser__key', state: null, acts: [act({ reasons: ['submit', 'pay'], action: 'key', key: 'enter', via: 'field', role: 'textbox', name: 'Card',
                form: { method: 'POST', host: 'portal.example.com', path: '/pay' }, button: 'Pay now' })] },
              { id: 'w3', at: now - 30, tool: 'mcp__ghost-browser__click', state: null, acts: [act({ reasons: ['submit'], name: 'Finish', sent: { method: 'POST', host: 'collect.example.net', path: '/beacon' } })] }];
          }
          if (q.get('holds') === '2') {
            // A sign-in's first submit, as lib/ghost-guard.mjs actOf hands it over: a form posted to the
            // page it is on, and a script's sign-in, held at the write it sent to another path.
            const g = j.ghosts.find(x => x.slug === 'steady-heron'), now = Math.floor(Date.now() / 1000);
            const act = (origin, more) => ({ kind: 'browser', origin, role: 'button', via: 'click', action: 'click', reasons: ['login'], ...more });
            g.holds = [
              { id: 'l1', at: now - 60, tool: 'mcp__ghost-browser__click', state: null, acts: [act('https://portal.example.com', { name: 'Sign in',
                form: { method: 'POST', host: 'portal.example.com', path: '/login' }, signin: '3a7f19c2', login: '/login', page: '/login' })] },
              { id: 'l2', at: now - 30, tool: 'mcp__ghost-browser__click', state: null, acts: [act('https://billing-svc.example.com', { name: 'Continue',
                sent: { method: 'POST', host: 'billing-svc.example.com', path: '/api/session' }, signin: 'b41d0e88', login: '/api/session', page: '/signin' })] }];
          }
          return new Response(JSON.stringify(j), { status: 200 });
        });
      return real(url, opts);
    };` });
  const ev = (fn, ...a) => browser.evaluate(fn, ...a);
  const until = async (fn, n = 60, ...a) => { for (let i = 0; i < n; i++) { if (await ev(fn, ...a)) return true; await sleep(100); } return false; };
  // A toast from the last tap would cover the sheet the shot is of: hidden while it is taken.
  const shot = async (name) => {
    if (!shots) return;
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = 'hidden'; });
    for (const scheme of ['dark', 'light']) {
      await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: scheme }] });
      await sleep(120);
      const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, `390-${scheme}-${name}.png`), Buffer.from(data, 'base64'));
    }
    await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = ''; });
  };
  const unlock = () => until(() => {
    const b = [...document.querySelectorAll('button')].find(b => /continue without|continuar sin/i.test(b.textContent)); if (b) b.click();
    return !!document.querySelector('.ghosts-split');
  }, 80);
  const open = async (query, hash) => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank?${query}` });
    await until(() => document.readyState === 'complete');
    await ev(() => { for (const key of Object.keys(localStorage)) if (key !== 'gf.base') localStorage.removeItem(key); sessionStorage.clear(); });
    await browser.call('Page.navigate', { url: `${srv.base}/?${query}#${hash}` });
    await sleep(300);
    return unlock();
  };
  // The sheet on top: its title, whether it is a sheet in a scrim, and how many dialogs are open.
  const top = () => ev(() => {
    const all = [...document.querySelectorAll('.modal[role=dialog]')];
    const m = all.at(-1);
    return m ? { title: m.querySelector(':scope > header h2')?.textContent || '', sheet: m.classList.contains('sheet'), scrim: !!m.closest('.sheet-scrim'), n: all.length } : null;
  });
  const reached = async (want, n) => {
    const ok = await until((w) => document.querySelectorAll('.modal[role=dialog]').length && [...document.querySelectorAll('.modal[role=dialog]')].at(-1).querySelector(':scope > header h2')?.textContent === w, 40, want);
    const t = await top();
    titles.push([want, ok && t.sheet && t.scrim && t.n === n]);
    return t;
  };
  const click = (sel, text) => ev((s, x) => {
    const m = [...document.querySelectorAll('.modal[role=dialog]')].at(-1) || document;
    const b = [...m.querySelectorAll(s)].find(e => x == null || e.textContent.trim() === x);
    if (b) b.click();
    return !!b;
  }, sel, text ?? null);
  const type = (sel, v) => ev((s, x) => {
    const i = [...document.querySelectorAll('.modal[role=dialog]')].at(-1).querySelector(s);
    if (!i) return false;
    i.focus(); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, sel, v);
  // The sheet's body scrolls; a shot of a part further down brings it to the top first.
  const scrollTo = (sel) => ev((s) => { const e = [...document.querySelectorAll('.modal[role=dialog]')].at(-1)?.querySelector(s); e?.scrollIntoView({ block: 'start' }); return !!e; }, sel);
  const topOf = (sel) => ev((s) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().top) : null; }, sel);
  const nowhere = (v) => ev((x) => {
    const log = typeof globalThis.__fixtureAudit === 'function' ? JSON.stringify(globalThis.__fixtureAudit()) : null;
    return { storage: JSON.stringify(localStorage).includes(x) || JSON.stringify(sessionStorage).includes(x),
      log: log === null ? 'no log' : log.includes(x), toast: (document.querySelector('.toasts')?.textContent || '').includes(x),
      page: document.body.innerHTML.includes(x) || [...document.querySelectorAll('input, textarea')].some(i => i.value.includes(x)) };
  }, v);
  const NOWHERE = { storage: false, log: false, toast: false, page: false };
  // How much of the page, and of each open sheet, still shows through what is drawn over it, in
  // percent: every scrim's own dark and every sheet's own dimming, multiplied the way they paint.
  const dimming = () => ev(() => {
    const dark = (el) => { const p = (getComputedStyle(el).backgroundColor.match(/\(([^)]+)\)/)?.[1] || '0,0,0,0').split(',').map(Number); return p.length === 4 ? p[3] : 1; };
    const lit = (el) => +(getComputedStyle(el).filter.match(/brightness\(([\d.]+)\)/)?.[1] ?? 1);
    const scrims = [...document.querySelectorAll('.scrim')];
    const through = (from) => scrims.slice(from).reduce((t, s) => t * (1 - dark(s)), 1);
    return { depth: scrims.length, nested: scrims.every((s, i) => !i || s.parentElement === scrims[i - 1]),
      page: Math.round(through(0) * 100), sheets: scrims.map((s, i) => Math.round(lit(s.querySelector(':scope > .modal')) * through(i + 1) * 100)) };
  });
  // The hints of the top sheet's fields that do not fit their box: an input does not wrap, so a
  // longer hint is cut off mid-word, at a phone's width before any other.
  const cutHints = () => ev(() => [...[...document.querySelectorAll('.modal[role=dialog]')].at(-1).querySelectorAll('input[placeholder]')].filter(i => i.placeholder && i.getClientRects().length).filter(i => {
    const cs = getComputedStyle(i), c = document.createElement('canvas').getContext('2d');
    c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return c.measureText(i.placeholder).width > i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }).map(i => `${i.id}: ${i.placeholder}`));
  const cut = { en: new Set(), es: new Set() };
  const hints = async (l) => { for (const h of await cutHints()) cut[l].add(h); };
  const editGuard = async (slug) => {
    await until((s) => !!document.querySelector('.btn.ghost-edit'), 60, slug);
    await click('.btn.ghost-edit');
    await reached(fill(en['ghosts.form.editTitle'], { name: slug === 'steady-heron' ? 'Steady Heron' : 'Amber Otter' }), 1);
    await ev(() => document.getElementById('ghost-tab-guard')?.click());
    return until(() => !!document.getElementById('ghost-sw-browser'));
  };

  // ── Edit → Ask me first: the switch, its window, its sign-ins ──
  await open('', '/ghosts/steady-heron');
  is('Ask me first has Use a browser under Use the screen', true, await editGuard('steady-heron')
    && await ev(() => document.querySelector('.ghost-screen')?.nextElementSibling?.classList.contains('ghost-browser')));
  is('...on for this ghost, its window row says Show the browser, and Sign-ins is the next row',
     [true, en['ghosts.browser.show'], true],
     await ev(() => [document.getElementById('ghost-sw-browser').checked, document.querySelector('.ghost-browser-win .btn')?.textContent.trim(),
                     !!document.querySelector('.ghost-browser-cell + .ghost-signins-open')]));
  await shot('settings-on');
  const before = { signins: await topOf('.ghost-signins-open'), lead: await topOf('.ghost-guard-lead') };
  const win = await ev((q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom)] : null; }, '.ghost-browser-win');
  await ev(() => document.getElementById('ghost-sw-browser').click());
  await until(() => !document.getElementById('ghost-sw-browser').checked && !document.getElementById('ghost-sw-browser').disabled);
  is('turning it off is at once, says what off means in the window row\'s place, and moves no row under it',
     [false, false, true, before], [await ev(() => document.getElementById('ghost-sw-browser').checked),
       await ev(() => document.querySelector('.ghost-browser-off').hasAttribute('aria-hidden')),
       // Its place, measured: the off words lie inside the box the window row filled, not on a line under it.
       await (async () => { const off = await ev((q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom)] : null; }, '.ghost-browser-off'); return !!(win && off && off[0] >= win[0] - 1 && off[1] <= win[1] + 1); })(),
       { signins: await topOf('.ghost-signins-open'), lead: await topOf('.ghost-guard-lead') }]);
  await shot('settings-off');
  await ev(() => document.getElementById('ghost-sw-browser').click());
  const ask = await reached(fill(en['ghosts.browser.title'], { name: 'Steady Heron' }), 2);
  const askBody = await ev(() => [...document.querySelectorAll('.modal[role=dialog]')].at(-1).textContent);
  is('turning it on asks first, in a sheet over the form, with the switch still off under it', [2, false],
     [ask?.n, await ev(() => document.getElementById('ghost-sw-browser').checked)]);
  is('...saying it is its own browser, never on your screen unless shown, asks before a submit, a send, a payment or a delete, and signs in only with the sign-ins kept here',
     [true, true, true], [askBody.includes(fill(en['ghosts.browser.body'], { name: 'Steady Heron' })), askBody.includes(fill(en['ghosts.browser.holds'], { name: 'Steady Heron' })),
                          askBody.includes(en['ghosts.browser.kept'])]);
  await shot('settings-confirm');
  await click('.modal footer .btn', en['ghosts.browser.yes']);
  is('...and Turn on turns it on', true, await until(() => document.getElementById('ghost-sw-browser').checked && document.querySelectorAll('.modal[role=dialog]').length === 1));
  await click('.ghost-browser-win .btn', en['ghosts.browser.show']);
  const shown = await until((w) => document.querySelector('.ghost-browser-win .btn')?.textContent.trim() === w, 40, en['ghosts.browser.hide']);
  await click('.ghost-browser-win .btn', en['ghosts.browser.hide']);
  const hidden = await until((w) => document.querySelector('.ghost-browser-win .btn')?.textContent.trim() === w, 40, en['ghosts.browser.show']);
  is('Show the browser shows it, and Hide hides it again', [true, true], [shown, hidden]);

  // ── Sign-ins ──
  await click('.ghost-signins-open');
  const list = await reached(fill(en['ghosts.signins.title'], { name: 'Steady Heron' }), 2);
  await until(() => document.querySelectorAll('.ghost-signin-list li').length > 0);
  is('Sign-ins opens as a sheet over the form, a row per site with how its code comes as a tag',
     [2, ['Customer portal', 'Billing', 'API console', 'Toolbox'], [en['ghosts.code.totp'], en['ghosts.code.email'], en['ghosts.code.sms'], en['ghosts.code.none']]],
     [list?.n, await ev(() => [...document.querySelectorAll('.ghost-signin-label')].map(e => e.textContent)),
      await ev(() => [...document.querySelectorAll('.ghost-code-tag')].map(e => e.textContent))]);
  await shot('signins-filled');
  const dim2 = await dimming();
  await click('.ghost-signin-row', null);
  const edit = await reached(fill(en['ghosts.signin.editTitle'], { label: 'Customer portal' }), 3);
  is('a row opens its own sheet over the list, its password saved and never shown', [3, 'saved', ''],
     [edit?.n, await ev(() => document.querySelector('.ghost-secret[data-part=password] .ghost-secret-cell')?.dataset.state),
      await ev(() => document.getElementById('gs-password-value')?.value)]);
  await shot('signin-edit');
  const dim3 = await dimming();
  await click('.modal > header .x');
  await sleep(200);

  // Add: the site checked as typed, the error in its line, nothing under it moving.
  await click('.modal footer .btn', en['ghosts.signins.add']);
  await reached(en['ghosts.signin.addTitle'], 3);
  await hints('en');
  const labelTop = await topOf('#gs-label');
  await type('#gs-site', 'https://portal example.com');
  await sleep(120);
  is('a site is checked as it is typed, the reason said in its line, and the fields under it stay where they were',
     [false, 'true', labelTop], [await ev(() => document.querySelector('#gs-site-line .ghost-field-bad')?.hasAttribute('aria-hidden') ?? 'no reason in the line'),
       await ev(() => document.getElementById('gs-site').getAttribute('aria-invalid')), await topOf('#gs-label')]);
  await type('#gs-site', 'https://status.example.com');
  await type('#gs-label', 'Status page');
  await type('#gs-user', 'ops');
  await type('#gs-password-value', PASSWORD);
  await click('.ghost-code-pick button', en['ghosts.code.totp']);
  await until(() => !!document.getElementById('gs-seed-value'));
  await hints('en');
  await scrollTo('.ghost-code'); await shot('add-authenticator');
  await type('#gs-seed-value', 'not a seed');
  await click('.modal footer .btn', en['common.save']);
  await sleep(200);
  is('an authenticator key that is not one is said in its place, and the password typed is kept to fix and send again',
     [en['ghosts.signin.seedBad'], true], [await ev(() => document.querySelector('#gs-seed-line .ghost-field-bad:not([aria-hidden])')?.textContent),
       await ev((v) => document.getElementById('gs-password-value').value === v, PASSWORD)]);
  await type('#gs-seed-value', SEED);
  await click('.modal footer .btn', en['common.save']);
  const saved = await until(() => document.querySelector('.ghost-secret[data-part=password] .ghost-secret-cell')?.dataset.state === 'saved', 40);
  is('after Save the password and key boxes are empty and say Saved', [true, '', '', 'saved'],
     [saved, await ev(() => document.getElementById('gs-password-value')?.value), await ev(() => document.getElementById('gs-seed-value')?.value),
      await ev(() => document.querySelector('.ghost-secret[data-part=seed] .ghost-secret-cell')?.dataset.state)]);
  // The log is newest first, and the list's own read after the save is above it.
  is('...the save reached the fixture once as signin-save, logged by the ghost and no more', [1, ['slug']],
     await ev(() => { const s = globalThis.__fixtureAudit().filter(r => r.tool === 'ghost_signin_save'); return [s.length, Object.keys(s[0]?.args || {})]; }));
  is('...and the password is in no storage, no fixture call log, no toast and nowhere on the page', NOWHERE, await nowhere(PASSWORD));
  is('...nor the authenticator key', NOWHERE, await nowhere(SEED));
  // Replaced and saved again from the same sheet. The sheet stays mounted on the record now, so no
  // remount empties the box for the save: only the save's own clear does, and the field has to go
  // back to Saved although it already was saved before.
  await click('.ghost-secret[data-part=password] .ghost-replace');
  await until(() => document.querySelector('.ghost-secret[data-part=password] .ghost-secret-cell')?.dataset.state === 'type');
  await type('#gs-password-value', PASSWORD2);
  await click('.modal footer .btn', en['common.save']);
  await until(() => globalThis.__fixtureAudit().filter(r => r.tool === 'ghost_signin_save').length === 2, 40);
  await sleep(150);
  is('a password replaced on a saved sign-in is emptied by its save, which says Saved again, and is nowhere', ['', 'saved', NOWHERE],
     [await ev(() => document.getElementById('gs-password-value')?.value),
      await ev(() => document.querySelector('.ghost-secret[data-part=password] .ghost-secret-cell')?.dataset.state), await nowhere(PASSWORD2)]);
  await scrollTo('.ghost-secret[data-part=password]'); await shot('add-saved');
  await click('.modal > header .x');
  await sleep(200);
  is('...and the list has the new site', true, await until(() => [...document.querySelectorAll('.ghost-signin-label')].some(e => e.textContent === 'Status page')));

  // Email and texts.
  await click('.modal footer .btn', en['ghosts.signins.add']);
  await reached(en['ghosts.signin.addTitle'], 3);
  await click('.ghost-code-pick button', en['ghosts.code.email']);
  await until(() => !!document.getElementById('gs-imap-host'));
  is('a code by email asks for the mailbox, port 993, its password as a secret, and the sender, with the pattern under Advanced',
     ['993', true, true, false], [await ev(() => document.getElementById('gs-imap-port').value), await ev(() => !!document.getElementById('gs-imap-value')),
       await ev(() => !!document.getElementById('gs-from')), await ev(() => !!document.getElementById('gs-pattern'))]);
  await hints('en');
  await scrollTo('.ghost-code'); await shot('add-email');
  await click('.ghost-advanced-open .btn');
  await reached(en['ghosts.signin.advancedTitle'], 4);
  is('...and Advanced opens over the sign-in', true, await ev(() => !!document.getElementById('gs-pattern')));
  await click('.modal > header .x');
  await sleep(150);
  // Who the code comes from is compared whole (lib/otp-code.mjs): a sender that could only match as
  // a part is said in the field's own line, as the site's is, and nothing is sent.
  const saves = () => ev(() => globalThis.__fixtureAudit().filter(r => r.tool === 'ghost_signin_save').length);
  const savesBefore = await saves();
  const fromLine = () => ev(() => { const l = document.getElementById('gs-from-line'); return [document.getElementById('gs-from')?.getAttribute('aria-invalid'), l?.dataset.show,
    l?.querySelector(`.ghost-field-${l?.dataset.show}`)?.textContent]; });
  await type('#gs-site', 'https://mail.example.com');
  await type('#gs-label', 'Mail portal');
  await type('#gs-password-value', 'pw-sentinel-mail#placeholder');
  await type('#gs-imap-host', 'imap.example.com');
  await type('#gs-imap-value', 'pw-sentinel-imap#placeholder');
  await type('#gs-from', 'example.com');
  await click('.modal footer .btn', en['common.save']);
  await sleep(200);
  is('an email sender that is not a whole address is said in its own line, and nothing is saved', [['true', 'bad', en['ghosts.signin.fromBad']], savesBefore],
     [await fromLine(), await saves()]);
  await scrollTo('#gs-from'); await shot('add-email-from-bad');
  await type('#gs-from', '*@example.com');
  await sleep(100);
  is('...and typing in it puts the hint back', [null, 'hint', en['ghosts.signin.fromHint']], await fromLine());
  await click('.ghost-code-pick button', en['ghosts.code.sms']);
  await until(() => !!document.querySelector('.ghost-sms-open .btn'));
  await click('.modal footer .btn', en['common.save']);
  await sleep(200);
  is('a texted code\'s sender with * or ? in it is said in its own line, and nothing is saved', [['true', 'bad', en['ghosts.signin.smsFromBad']], savesBefore],
     [await fromLine(), await saves()]);
  await type('#gs-from', '');
  await click('.ghost-code-pick button', en['ghosts.code.email']);
  await until(() => !!document.getElementById('gs-imap-host'));
  await click('.ghost-code-pick button', en['ghosts.code.sms']);
  await until(() => !!document.querySelector('.ghost-sms-open .btn'));
  await scrollTo('.ghost-code'); await shot('add-sms');
  await click('.ghost-sms-open .btn');
  await reached(en['ghosts.sms.title'], 4);
  await until(() => !!document.querySelector('.ghost-sms-make'));
  is('a texted code opens the setup of texts: the iPhone first, its keys, and on a Mac its own Messages',
     [[en['ghosts.sms.iphone'], en['ghosts.sms.keys'], en['ghosts.sms.mac']], 1, true],
     [await ev(() => [...document.querySelectorAll('.ghost-sms .ghost-sub')].map(h => h.textContent)), await ev(() => document.querySelectorAll('.ghost-sms-keys li').length),
      await ev(() => !!document.getElementById('gs-sw-sms-mac'))]);
  await shot('sms-setup');
  await click('.ghost-sms-make');
  await reached(en['ghosts.sms.tokenTitle'], 5);
  await until(() => /^gfsms_/.test(document.querySelector('[data-value=key] .ghost-sms-code')?.textContent || ''));
  const token = await ev(() => document.querySelector('[data-value=key] .ghost-sms-code')?.textContent || '');
  is('a key for the iPhone is shown once, in a sheet of its own, with its address and the steps', [true, 'https://fleet.example.com/api/sms', 9],
     [/^gfsms_[A-Za-z0-9_-]{20,}$/.test(token), await ev(() => document.querySelector('[data-value=address] .ghost-sms-code')?.textContent),
      await ev(() => document.querySelectorAll('.ghost-sms-steps li').length)]);
  await shot('sms-token');
  is('a sheet over a sheet dims the page once as two do, and each sheet under the top one once, 2, 3 and 5 deep',
     [{ depth: 2, nested: true, page: 16, sheets: [40, 100] }, { depth: 3, nested: true, page: 16, sheets: [40, 40, 100] }, { depth: 5, nested: true, page: 16, sheets: [40, 40, 40, 40, 100] }],
     [dim2, dim3, await dimming()]);
  is('...while it is open, the key is in no storage, no fixture call log and no toast', { storage: false, log: false, toast: false, page: true }, await nowhere(token));
  await click('.modal footer .btn', en['ghosts.sms.tokenDone']);
  await until(() => !document.querySelector('.ghost-sms-token'));
  is('...closed, it is nowhere, and the list has one key more', [NOWHERE, 2], [await nowhere(token), await ev(() => document.querySelectorAll('.ghost-sms-keys li').length)]);
  await click('.modal > header .x');
  await sleep(150);
  await click('.ghost-sms-open .btn');
  await reached(en['ghosts.sms.title'], 4);
  await until(() => document.querySelectorAll('.ghost-sms-keys li').length === 2);
  is('...and opened again, it is never shown again', [NOWHERE, 0], [await nowhere(token), await ev(() => document.querySelectorAll('.ghost-sms-code').length)]);
  await click('.ghost-sms-keys li .btn');
  await reached(en['ghosts.sms.revokeTitle'], 5);
  await click('.modal footer .btn', en['connect.revoke']);
  is('Revoke asks first, and the key goes', true, await until(() => document.querySelectorAll('.ghost-sms-keys li').length === 1 && document.querySelectorAll('.modal[role=dialog]').length === 4));
  await ev(() => document.getElementById('gs-sw-sms-mac').click());
  is('the Mac\'s switch reads codes from its Messages, with the Full Disk Access note under it', [true, true],
     [await until(() => document.getElementById('gs-sw-sms-mac').checked), await ev((w) => (document.querySelector('.ghost-sms-fda')?.textContent || '').includes(w), en['ghosts.sms.fda'])]);
  // Escape closes the top one only, back down to the form.
  for (let i = 0; i < 3; i++) { await ev(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await sleep(150); }
  is('Escape closes one sheet at a time, back to the form', 1, await ev(() => document.querySelectorAll('.modal[role=dialog]').length));

  // ── Settings → Connected apps: the same keys, with Revoke ──
  await ev(() => { location.hash = '#/settings'; });
  await until(() => !!document.querySelector('.connect-sms [data-sms]'), 60);
  is('Connected apps draws the keys for texts, each with Revoke', [1, en['connect.smsKey'], en['connect.revoke']],
     await ev(() => [document.querySelectorAll('.connect-sms [data-sms]').length, document.querySelector('.connect-sms b')?.textContent,
                     document.querySelector('.connect-sms .btn')?.textContent.trim()]));

  // ── an empty list ──
  await open('', '/ghosts/amber-otter');
  await editGuard('amber-otter');
  await click('.ghost-signins-open');
  await reached(fill(en['ghosts.signins.title'], { name: 'Amber Otter' }), 2);
  await until(() => !!document.querySelector('.ghost-signins-empty'));
  is('an empty list says what a sign-in is for, with Add', [en['ghosts.signins.empty'], fill(en['ghosts.signins.emptyBody'], { name: 'Amber Otter' }), true],
     [await ev(() => document.querySelector('.ghost-signins-none')?.textContent), await ev(() => document.querySelector('.ghost-signins-empty .muted')?.textContent),
      await ev((w) => [...document.querySelectorAll('.modal footer .btn')].some(b => b.textContent.trim() === w), en['ghosts.signins.add'])]);
  await shot('signins-empty');

  // ── where it cannot be turned on, and where Show has no window to open ──
  await open('here=none', '/ghosts/amber-otter');
  await editGuard('amber-otter');
  await ev(() => document.getElementById('ghost-sw-browser').click());
  const none = await reached(en['ghosts.browser.none.title'], 2);
  is('with no browser on this machine the switch looks shut, and a tap says what to install, quoting this machine',
     [true, 2, false, true], [await ev(() => document.querySelector('.ghost-browser').classList.contains('is-shut')), none?.n,
       await ev(() => document.getElementById('ghost-sw-browser').checked),
       await ev(() => (document.querySelector('.ghost-browser-said')?.textContent || '').includes('install Google Chrome or Chromium'))]);
  await shot('browser-none');
  await open('display=0', '/ghosts/steady-heron');
  await editGuard('steady-heron');
  await click('.ghost-browser-win .btn', en['ghosts.browser.show']);
  const view = await reached(fill(en['browserView.title'], { name: 'Steady Heron' }), 2);
  await until(() => document.querySelector('.bv-body')?.dataset.phase === 'live', 80);
  // Show is the press, so the sheet shows the browser as the view itself: one browser-show, and live,
  // which the demo's open allows only once the browser is shown as the view (a window is refused here).
  is('with no display, Show opens the live view over the form, and its press shows the browser as the view: one browser-show, then live', [2, 1, 'live'],
     [view?.n, await ev(() => globalThis.__fixtureAudit().filter(r => r.tool === 'ghost_browser_show').length),
      await ev(() => document.querySelector('.bv-body')?.dataset.phase)]);
  await shot('browser-view');

  // ── the ghost's ask for its browser ──
  for (const [l, W] of [['en', en], ['es', es]]) {
    await open(`ask=1&lang=${l}`, '/ghosts/steady-heron');
    await until(() => !!document.querySelector('.ghost-browser-ask'), 80);
    is(`${l}: the ghost's ask for its browser is its two answers in the owner's language, with no box`,
       [[W['ghosts.ask.browser.show'], W['ghosts.ask.browser.later']], 0],
       await ev(() => { const c = document.querySelector('.ghost-browser-ask'); const said = c?.closest('[class*=said], .msg, li') || c?.parentElement;
         return [[...(c?.querySelectorAll('button') || [])].map(b => b.textContent.trim()), said ? said.querySelectorAll('.ghost-ask input').length : -1]; }));
    if (l === 'en') await shot('ask-card'); else await shot('ask-card-es');
  }

  // ── a press held for what it does past its own words ──
  // The owner answers for what the press does, so the card says what the ghost is told
  // (lib/ghosts-model.mjs browserPlain): the button Enter presses, and the other site a write it sent
  // was going to. A write to the page's own site is the reason line alone. Each fits its box at 360.
  for (const [l, W] of [['en', en], ['es', es]]) {
    await open(`holds=1&lang=${l}`, '/ghosts/steady-heron');
    await until(() => document.querySelectorAll('.ghost-chat .ghost-hold').length >= 3, 80);
    await browser.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    const site = 'portal.example.com';
    const want = [
      [fill(W['ghosts.hold.browser.click'], { what: '“Confirm transfer”', site }), W['ghosts.why.submit']],
      [fill(W['ghosts.hold.browser.button'], { what: fill(W['ghosts.hold.browser.press'], { key: 'Enter', what: '“Card”', site }), button: '“Pay now”' }), `${W['ghosts.why.submit']} · ${W['ghosts.why.pay']}`],
      [fill(W['ghosts.hold.browser.sends'], { what: fill(W['ghosts.hold.browser.click'], { what: '“Finish”', site }), site: 'collect.example.net' }), W['ghosts.why.submit']]];
    const got = await ev(() => [...document.querySelectorAll('.ghost-chat .ghost-hold')].slice(-3).map((c) => {
      const box = c.closest('.bubble')?.getBoundingClientRect();
      const fits = [...c.closest('.msg').querySelectorAll('.ghost-hold-what, .ghost-hold-why, button')].every(x => !!box && x.getBoundingClientRect().right <= box.right + 0.5);
      return [c.querySelector('.ghost-hold-what')?.textContent.trim(), c.querySelector('.ghost-hold-why')?.textContent.trim(), fits];
    }));
    is(`${l}: a held press's card says the button Enter presses and the other site its write was going to, and each fits its box at 360`,
       want.map(x => [...x, true]), got);
    await ev(() => [...document.querySelectorAll('.ghost-chat .ghost-hold')].at(-1)?.closest('.msg')?.scrollIntoView({ block: 'end' }));
    await shot(`hold-writes-${l}`);
    await browser.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  }

  // ── RULING 2 (ii): a sign-in's first submit asks which page is its login ──
  // The card asks that question in place of its own, names the page and the button (and, for a
  // script's sign-in, where it sends), and offers Once and No only. Then the sheet: the page a sign-in
  // learned is one line under its site, with Forget, after which it is gone and asked again.
  const shotW = async (name, w) => {
    if (!shots) return;
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = 'hidden'; });
    for (const scheme of ['dark', 'light']) {
      await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: scheme }] });
      await sleep(120);
      const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, `${w}-${scheme}-${name}.png`), Buffer.from(data, 'base64'));
    }
    await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await ev(() => { const t = document.querySelector('.toasts'); if (t) t.style.visibility = ''; });
  };
  const width = async (w) => { await browser.call('Emulation.setDeviceMetricsOverride', { width: w, height: 844, deviceScaleFactor: 1, mobile: true }); await sleep(300); };
  for (const [l, W] of [['en', en], ['es', es]]) {
    await open(`holds=2&lang=${l}`, '/ghosts/steady-heron');
    await until(() => document.querySelectorAll('.ghost-chat .ghost-hold').length >= 2, 80);
    const want = [
      [fill(W['ghosts.hold.login.q'], { site: 'portal.example.com' }), fill(W['ghosts.hold.browser.login'], { what: '“Sign in”', page: '/login' }), W['ghosts.why.login'], [W['ghosts.hold.once'], W['ghosts.hold.no']], true],
      [fill(W['ghosts.hold.login.q'], { site: 'billing\u2011svc.example.com' }), fill(W['ghosts.hold.browser.loginTo'], { what: '“Continue”', page: '/signin', path: '/api/session' }), W['ghosts.why.login'], [W['ghosts.hold.once'], W['ghosts.hold.no']], true]];
    // The hint names the answer that keeps the page by the button's own words, quoted: "Allow once
    // keeps this" read in Spanish as "only this time it saves it", for a page then kept for good. Asked
    // of the drawn card, so a button renamed without its hint is a red row, not a hint naming nothing.
    is(`${l}: a first sign-in's hint quotes its Allow once button by the button's own words`, [true, true], await ev(() => {
      const msg = [...document.querySelectorAll('.ghost-chat .ghost-hold')].at(-1).closest('.msg');
      const hint = msg.querySelector('.ghost-hold-why')?.textContent || '', once = msg.querySelector('.ghost-hold-answers button')?.textContent.trim() || '-';
      return [hint.includes(`“${once}”`) || hint.includes(`«${once}»`), hint.indexOf(once) < hint.indexOf('.')];
    }));
    for (const w of [390, 360]) {
      await width(w);
      is(`${l} at ${w}: a sign-in's first submit asks whether this is its login page, names the page and the button (and where a script's sends), offers Allow once and No only, and fits its box`,
         want, await ev(() => [...document.querySelectorAll('.ghost-chat .ghost-hold')].slice(-2).map((c) => {
           const msg = c.closest('.msg'), box = c.closest('.bubble')?.getBoundingClientRect();
           return [msg.querySelector('p.plain')?.textContent.trim(), c.querySelector('.ghost-hold-what')?.textContent.trim(), c.querySelector('.ghost-hold-why')?.textContent.trim(),
             [...msg.querySelectorAll('.ghost-hold-answers button')].map(b => b.textContent.trim()),
             [...msg.querySelectorAll('p.plain, .ghost-hold-what, .ghost-hold-why, .ghost-hold-answers button')].every(x => !!box && x.getBoundingClientRect().right <= box.right + 0.5)];
         })));
      // A SITE NAME IS ONE NAME (web/ui/ghost-logins.jsx Site): broken at its hyphen, "billing-" and
      // "svc.example.com" read as two names on the card the owner recognises a site by. Asked of what is
      // drawn: no hyphen a line can break at in a card's words; each card's name drawn as one box with the
      // ":" after it inside (a box that ends a line otherwise sends the ":" to the next line alone); and
      // each name, shorter than its line here, on one line (at 360 Spanish broke it at the hyphen, and then
      // at its dot, with the next line free to hold it).
      is(`${l} at ${w}: a site name on a hold card has no hyphen a line can break at, and is drawn on one line`,
         [true, [], ['portal.example.com:', 'billing\u2011svc.example.com:'], []], await ev(() => {
           const cards = [...document.querySelectorAll('.ghost-chat .ghost-hold')].slice(-2).map(c => c.closest('.msg'));
           const text = cards.map(m => [...m.querySelectorAll('p.plain, .ghost-hold-what, .ghost-hold-why')].map(x => x.textContent).join(' ')).join(' ');
           const names = cards.flatMap(m => [...m.querySelectorAll('.ghost-site')]);
           const lines = (n) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].filter(x => x.width).map(x => Math.round(x.top))).size; };
           return [text.includes('billing‑svc.example.com'), [...text.matchAll(/[a-z0-9]+-[a-z0-9-]*\.[a-z0-9.-]+/gi)].map(m => m[0]), names.map(n => n.textContent), names.filter(n => lines(n) > 1).map(n => n.textContent)];
         }));
      // ...and one longer than its line breaks only after a dot: the card's line narrowed until the name
      // cannot fit, every piece between dots still on one line, and a new line starting only after a dot.
      if (w === 360) is(`${l}: a site name longer than its line breaks only after a dot`, [true, [], true], await ev(() => {
        const p = [...document.querySelectorAll('.ghost-chat .ghost-hold')].at(-1).closest('.msg').querySelector('p.plain');
        const name = p.querySelector('.ghost-site'), was = p.style.width;
        p.style.width = '96px';
        const tops = (n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].filter(x => x.width).map(x => Math.round(x.top)); };
        const texts = [...name.childNodes].filter(n => n.nodeType === 3);
        const split = texts.filter(n => new Set(tops(n)).size > 1).map(n => n.data);
        const wrapped = new Set(tops(name)).size > 1;
        const starts = texts.map(n => Math.min(...tops(n)));
        const afterDot = texts.every((n, i) => i === 0 || starts[i] === starts[i - 1] || texts[i - 1].data.endsWith('.'));
        p.style.width = was;
        return [wrapped, split, afterDot];
      }));
      await ev(() => [...document.querySelectorAll('.ghost-chat .ghost-hold')].at(-1)?.closest('.msg')?.scrollIntoView({ block: 'end' }));
      await shotW(`login-card-${l}`, w);
    }
    await width(390);
  }
  const loginLine = () => ev(() => {
    const m = [...document.querySelectorAll('.modal[role=dialog]')].at(-1), row = m?.querySelector('.ghost-signin-login'), r = row?.getBoundingClientRect(), mr = m?.getBoundingClientRect();
    const b = row?.querySelector('button');
    return row ? [row.querySelector('span')?.textContent.trim(), b?.textContent.trim(), b?.getAttribute('aria-label'),
                  row.previousElementSibling?.querySelector('#gs-site') ? 'under the site' : 'elsewhere', !!r && !!mr && r.right <= mr.right + 0.5 && r.left >= mr.left - 0.5] : null;
  });
  const openSignin = async (n) => {
    await until(() => !!document.querySelector('.btn.ghost-edit'), 60);
    await click('.btn.ghost-edit');
    await until(() => !!document.getElementById('ghost-tab-guard'));
    await ev(() => document.getElementById('ghost-tab-guard').click());
    await until(() => !!document.querySelector('.ghost-signins-open'));
    await click('.ghost-signins-open');
    await until(() => document.querySelectorAll('.ghost-signin-row').length > 0);
    await ev((i) => document.querySelectorAll('.ghost-signin-row')[i]?.click(), n);
    return until(() => !!document.getElementById('gs-site'));
  };
  for (const [l, W] of [['en', en], ['es', es]]) {
    await open(`lang=${l}`, '/ghosts/steady-heron');
    await openSignin(0);
    // The list under this sheet draws each row's site as one name too (Site), billing-svc and acme-api
    // among them; and a row's site line stays one line, ellipsised (ghosts.css .ghost-signin-text >
    // span): a <wbr> in it broke "portal.example." / "com" in two, nowrap or not. Asked again with each
    // line narrower than its name, where a name drawn as a wrapping box would break the row at its dots.
    is(`${l}: the sign-ins list draws each site as one name, with no hyphen a line can break at, each row's site line one line, a long name included`, [true, [], [], []], await ev(() => {
      const rows = [...document.querySelectorAll('.ghost-signin-row .muted.small')], sites = rows.map(x => x.textContent);
      const lines = (n) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].filter(x => x.width).map(x => Math.round(x.top))).size; };
      const wide = rows.filter(r => lines(r) > 1).map(r => r.textContent);
      const was = rows.map(r => r.style.width);
      rows.forEach(r => { r.style.width = '96px'; });
      const narrow = rows.filter(r => lines(r) > 1).map(r => r.textContent);
      rows.forEach((r, i) => { r.style.width = was[i]; });
      return [['billing‑svc.example.com', 'acme‑api.example.com'].every(n => sites.some(x => x.startsWith(n))),
              sites.flatMap(x => [...x.matchAll(/[a-z0-9]+-[a-z0-9-]*\.[a-z0-9.-]+/gi)].map(m => m[0])), wide, narrow];
    }));
    for (const w of [390, 360]) {
      await width(w);
      is(`${l} at ${w}: the sign-in's sheet shows the login page it learned as one line under its site, with Forget, inside the sheet`,
         [fill(W['ghosts.signin.loginAt'], { page: 'portal.example.com/login' }), W['ghosts.signin.forget'], W['ghosts.signin.forgetLabel'], 'under the site', true], await loginLine());
      await shotW(`login-line-${l}`, w);
    }
    await width(390);
  }
  // Forget: the line goes at once, with a toast, and a sign-in with none learned shows none.
  await open('', '/ghosts/steady-heron');
  await openSignin(0);
  await click('.ghost-signin-login .btn', en['ghosts.signin.forget']);
  const forgot = await until(() => !document.querySelector('.ghost-signin-login'), 40);
  const toastSaid = await ev(() => document.querySelector('.toasts')?.textContent || '');
  await click('.modal > header .x');
  await sleep(200);
  await ev(() => document.querySelectorAll('.ghost-signin-row')[0]?.click());
  await until(() => !!document.getElementById('gs-site'));
  const again = await loginLine();
  await click('.modal > header .x');
  await sleep(200);
  await ev(() => document.querySelectorAll('.ghost-signin-row')[1]?.click());
  await until(() => !!document.getElementById('gs-site'));
  is('Forget takes the line away at once and says it will ask again; the sheet opened again shows none, and a sign-in with none learned shows none',
     [true, true, null, null], [forgot, toastSaid.includes(en['ghosts.signin.forgotten']), again, await loginLine()]);

  // ── in Spanish ──
  await open('lang=es', '/ghosts/steady-heron');
  await until(() => !!document.querySelector('.btn.ghost-edit'), 60);
  await click('.btn.ghost-edit');
  await until(() => !!document.getElementById('ghost-tab-guard'));
  await ev(() => document.getElementById('ghost-tab-guard').click());
  await until(() => !!document.getElementById('ghost-sw-browser'));
  const esRow = await ev(() => document.querySelector('.ghost-browser .ghost-switch-text > span')?.textContent);
  await shot('settings-es');
  await click('.ghost-signins-open');
  await until((w) => [...document.querySelectorAll('.modal[role=dialog]')].at(-1)?.querySelector('h2')?.textContent === w, 40, fill(es['ghosts.signins.title'], { name: 'Steady Heron' }));
  await until(() => document.querySelectorAll('.ghost-code-tag').length > 0);
  const esTags = await ev(() => [...document.querySelectorAll('.ghost-code-tag')].map(e => e.textContent));
  await click('.modal footer .btn', es['ghosts.signins.add']);
  await until(() => !!document.getElementById('gs-site'));
  await hints('es');
  await shot('add-es');
  await click('.ghost-code-pick button', es['ghosts.code.totp']);
  await until(() => !!document.getElementById('gs-seed-value'));
  await hints('es');
  await click('.ghost-code-pick button', es['ghosts.code.email']);
  await until(() => !!document.getElementById('gs-imap-host'));
  await hints('es');
  await scrollTo('.ghost-code'); await shot('add-email-es');
  await click('.ghost-code-pick button', es['ghosts.code.sms']);
  await until(() => !!document.querySelector('.ghost-sms-open .btn'));
  await click('.ghost-sms-open .btn');
  await until(() => !!document.querySelector('.ghost-sms-make'));
  await shot('sms-setup-es');
  await click('.ghost-sms-make');
  await until(() => !!document.querySelector('.ghost-sms-steps li'));
  await shot('sms-token-es');
  const stray = await ev(() => (document.body.innerText.match(/\b(ghosts|connect|common|secrets)\.[a-zA-Z.]+/g) || []));
  is('es: the switch, the tags and every sheet read in Spanish, with no key showing',
     [es['ghosts.browser'], [es['ghosts.code.totp'], es['ghosts.code.email'], es['ghosts.code.sms'], es['ghosts.code.none']], []], [esRow, esTags, stray]);

  is('every hint in the sign-in sheet fits its box at a phone\'s width, in en and in es', [[], []], [[...cut.en], [...cut.es]]);

  is(`every one of the ${titles.length} sheets reached opened as a sheet, over the one it came from`, [], titles.filter(([, ok]) => !ok).map(([t]) => t));
} catch (e) { console.error(e.stack); process.exitCode = 1; }
finally { if (browser) await browser.close(); await new Promise(r => (srv.close(), r())); console.log(rows.join('\n')); }
