#!/usr/bin/env node
// test/helpers/local-enrol-check.mjs — the Mac enrols its own passkey at http://localhost,
// in a real browser, through the lock's own enrolment field (web/src/lock.jsx).
//
//     node test/helpers/local-enrol-check.mjs <fleet-serve.mjs> <port> <client-id>
//
// Run with the daemon's own HOME and GHOSTFLEET_SERVE_CONFIG: it opens the enrolment window
// with `fleet-serve enroll` and reads the config afterwards to see what was stored.
// One "name <US> want <US> got" row per check, or a #SKIP row when there is no Chrome.
//
// Touch ID IS A VIRTUAL AUTHENTICATOR. CDP's WebAuthn domain gives the page a platform
// authenticator (internal transport, user verification, resident keys) that answers
// navigator.credentials itself, so what runs is web/passkey.js's own ceremony, the
// browser's own clientDataJSON for origin http://localhost:<port>, and fleet-serve's own
// checks. Nothing on the wire is built by this file. That is the point: serve-local.mjs
// proves the server's rules with a synthetic authenticator, and this proves a browser at
// localhost satisfies them. Those two can disagree, on the origin string the browser
// writes, the rp id it signs and whether http://localhost counts as a secure context.
//
// `localhost` IS MAPPED TO 127.0.0.1. The suite's stand-in for the tailnet bind is ::1,
// and a browser that tried ::1 first would land on the other listener. The owner's Mac has
// nothing on ::1, so its browser falls back to 127.0.0.1 on its own. The page's origin, and
// with it the secure context and the rp id, are decided by the URL's name, not by the
// address it resolved to, so the mapping changes nothing the test is about.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';

const [serveJs, port, clientId = 'mac'] = process.argv.slice(2);
const URL_ = `http://localhost:${port}/`;
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const done = (code = 0) => { console.log(rows.join('\n')); process.exit(code); };
process.on('uncaughtException', (e) => { console.log(rows.join('\n')); console.error(String(e && e.stack || e)); process.exit(1); });

let b;
try {
  b = await launch({ width: 430, height: 900, scale: 1, mobile: false,
    args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { rows.push('#SKIP' + US + 'localhost enrolment in a browser' + US + 'no chrome'); done(0); }
  throw e;
}
async function until(cond, ms = 10000) {
  const t0 = Date.now();
  let v = await cond();
  while (!v && Date.now() - t0 < ms) { await sleep(100); v = await cond(); }
  return v;
}
// Buttons are matched by their label, as somebody looking at the screen would find them.
const click = (label) => b.evaluate((l) => {
  const x = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === l);
  if (!x || x.disabled) return false;
  x.click(); return true;
}, label);
// LOCKED IS THE LOCK CARD, and IN is the app's sidebar. Both are asked: between a reload and
// the first paint neither is drawn, and "no lock card" alone read that blank moment as a way in.
const page = () => b.evaluate(() => ({
  locked: !!document.querySelector('.auth-card'),
  in: !document.querySelector('.auth-card') && !!document.querySelector('nav.side'),
  buttons: [...document.querySelectorAll('button')].map(e => e.textContent.trim()).filter(Boolean),
  card: ((document.querySelector('.auth-card') || {}).textContent || '').trim(),
  err: ((document.querySelector('.auth-card .err') || {}).textContent || '').trim(),
  secure: window.isSecureContext,
  origin: location.origin,
}));
const CODE_FIELD = '.auth-card input[autocomplete="one-time-code"]';

try {
  await b.call('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await b.call('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

  // THE WORDS NAME THE DEVICE. The platform is set explicitly, because a dev Mac's Chrome
  // reports MacIntel and a runner's reports Linux, and each direction has to be seen on
  // both. A phone keeps "this phone", a desktop Mac is "this Mac" with Touch ID, and an
  // iPad (MacIntel with touch points) is not mistaken for a Mac.
  const ua = await b.evaluate(() => navigator.userAgent);
  const as = async (platform, touch) => {
    await b.call('Emulation.setUserAgentOverride', { userAgent: ua, platform });
    await b.call('Emulation.setTouchEmulationEnabled', touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await b.call('Page.navigate', { url: URL_ });
    await until(async () => (await page()).buttons.some(x => x === en['dev.phone.enrolBtn'] || x === en['dev.mac.enrolBtn']));
    return (await page()).buttons.find(x => x === en['dev.phone.enrolBtn'] || x === en['dev.mac.enrolBtn']) || '(no enrol button)';
  };
  is('a phone is offered to set up this phone', en['dev.phone.enrolBtn'], await as('iPhone', true));
  is('an iPad is not mistaken for a Mac', en['dev.phone.enrolBtn'], await as('MacIntel', true));
  const enrolLabel = await as('MacIntel', false);
  const p0 = await page();
  is('the page at localhost is a secure context', true, p0.secure);
  is('...whose origin is http://localhost:<port>', `http://localhost:${port}`, p0.origin);
  is('a Mac with no unlock is offered to set up this Mac', en['dev.mac.enrolBtn'], enrolLabel);
  // With no window open, the card says where to open one. It asks the server before anything
  // is typed, so the sentence arrives a moment after the button does.
  is('...and the card says where to run the command', true,
     !!(await until(async () => (await page()).card.includes(en['dev.mac.enrol']))));

  const code = (execFileSync(process.execPath, [serveJs, 'enroll', clientId], { encoding: 'utf8' })
    .match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
  is('fleet-serve opened an enrolment window', true, !!code);
  // The card asks once per open, so the window it can see is the one open when it was drawn.
  await b.call('Page.reload', {});
  is('...and a card drawn after it says the window is open', true,
     !!(await until(async () => (await page()).card.includes(en['lock.windowOpen'].replace('{client}', 'mac')))));
  // Typed the way a person types it: into the card's code field, then its button.
  await until(() => b.evaluate((s) => !!document.querySelector(s), CODE_FIELD));
  await b.evaluate((c, s) => {
    const i = document.querySelector(s);
    i.value = c; i.dispatchEvent(new Event('input', { bubbles: true }));
  }, code, CODE_FIELD);
  await until(() => click(en['dev.mac.enrolBtn']));
  const unlocked = await until(async () => (await page()).in);
  const p1 = await page();
  is('the code field enrols the Mac and unlocks it', true, unlocked || p1.err || p1.buttons.join(', '));

  // What the server stored: a localhost passkey, on the client the window was opened for.
  const cfg = JSON.parse(fs.readFileSync(process.env.GHOSTFLEET_SERVE_CONFIG, 'utf8'));
  const cl = (cfg.clients || []).find(x => x.id === clientId);
  is('the server enrolled the passkey', 1, cl ? (cl.creds || []).length : 0);
  is('...as a localhost passkey', 'localhost', cl && cl.creds && cl.creds[0] && cl.creds[0].rp_id);
  const cred = await b.call('WebAuthn.getCredentials', { authenticatorId });
  is('the authenticator holds one credential, for rp localhost', 'localhost',
     (cred.credentials || []).map(x => x.rpId).join(',') || 'none');

  // A COLD OPEN: no session, the passkey on the device. The way in is Touch ID, not the
  // enrolment sheet again, and it signs in against the same listener.
  //   THE LOCK SCREEN CANNOT BE WATCHED FOR. The app makes its one automatic attempt on open,
  // and a virtual authenticator answers it before the first poll: on both CI runners the
  // page was already unlocked when it was first read, and "locked again" went red on a
  // client that was right. So the cold open is proved by what it cost: the session the page
  // held is gone, the authenticator signed one more time, and the page holds a NEW token.
  const signs = async () => ((await b.call('WebAuthn.getCredentials', { authenticatorId })).credentials || [])
    .reduce((n, x) => n + (x.signCount || 0), 0);
  // The session token only (web/api.js tokenKey): the page keeps other things in sessionStorage
  // too, and history.js's entry differs on every load, so a join of everything always "changed".
  const tokens = () => b.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('gf.session')).sort().map(k => sessionStorage.getItem(k)).join('|'));
  const before = { signs: await signs(), tok: await tokens() };
  //   A COLD OPEN IS A NEW PAGE, not this one emptied. This used to clear sessionStorage under the
  // running app and reload it, and the app went on running until the reload replaced it. Every
  // answer to its polls carries the session's new deadline, which it stores with the token
  // (web/api.js slid), so the token it had was written back, and a reload keeps sessionStorage
  // on purpose (the app reloads itself to take a new client). The "cold" open then resumed the
  // old session and nobody was asked for the passkey: "signCount 1 -> 1" on a Linux runner,
  // with the rows after it green. Measured here: the token was back 500 ms after the clear. So
  // the app is left first. Its document is gone once this tab is on another page of the same
  // origin, and the storage, which belongs to the tab and the origin, is emptied from there.
  await b.call('Page.navigate', { url: `${URL_}healthz` });
  if (!await until(() => b.evaluate(() => location.pathname === '/healthz' && document.readyState === 'complete'))) throw new Error('the tab never left the app for /healthz, so no cold open could be made');
  await b.evaluate(() => { sessionStorage.clear(); });
  await b.call('Page.navigate', { url: URL_ });
  // The app may make its one automatic attempt on open; otherwise the button is the way.
  let in2 = await until(async () => (await page()).in && (await tokens()) !== '', 3000);
  if (!in2) {
    const p = await page();
    const unlockLabel = p.buttons.find(x => /^unlock with /i.test(x));
    if (unlockLabel) await click(unlockLabel);
    in2 = await until(async () => (await page()).in && (await tokens()) !== '');
  }
  const p2 = await page();
  is('a cold open asks the passkey again', true, (await signs()) > before.signs || `signCount ${before.signs} -> ${await signs()}`);
  is('...and is let in on a new token', true, ((await tokens()) !== '' && (await tokens()) !== before.tok) || 'same or no token');
  is('...and the passkey unlocks it', true, in2 || p2.err || p2.buttons.join(', '));
  // The sensor the unlock button names, asked of the function the label is built from:
  // the button usually reads "unlocking…" by the time it could be read, for the reason above.
  is('...and the sensor it names is Touch ID', 'Touch ID', await b.evaluate(async () =>
    (await import('./passkey.js')).device().sensor));
  const cfg2 = JSON.parse(fs.readFileSync(process.env.GHOSTFLEET_SERVE_CONFIG, 'utf8'));
  // A RELOAD IS NOT A LOCK. The page holds a session and has asked whether it is still good; with the
  // answer held on its way, the lock card used to be up, asking for a finger nobody needed.
  const held = [];
  b.onEvent((m, p) => { if (m === 'Fetch.requestPaused') held.push(p.requestId); });
  await b.call('Fetch.enable', { patterns: [{ urlPattern: '*/api/projects*' }] });
  const signs3 = await signs();
  await b.call('Page.reload', {});
  await until(() => held.length);
  is('a reload that is still signed in, its first answer not in yet: no lock card', 'no lock, not in, busy',
     await b.evaluate(() => `${document.querySelector('.auth-card') ? 'a lock card' : 'no lock'}, ${document.querySelector('nav.side') ? 'in' : 'not in'}${document.querySelector('[aria-busy=true]') ? ', busy' : ''}`));
  await b.call('Fetch.disable');                                 // which lets the held ones go on
  is('...and it opens with no passkey', 'in, 0 asked', `${await until(async () => (await page()).in) ? 'in' : 'not in'}, ${await signs() - signs3} asked`);
  is('...without enrolling a second one', 1, ((cfg2.clients || []).find(x => x.id === clientId)?.creds || []).length);

  // TOUCH ID CLOSED WITHOUT A FINGER. The app asks by itself when it opens, and the person closes the
  // sheet after a while: the card under it has long been drawn, and its button is the only way in. The
  // sheet is held here until the card has painted twice, so nothing the card does once by itself, after
  // it is first drawn, is what brings the button back.
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const c = navigator.credentials, get = c.get.bind(c);
    let first = true;
    c.get = (o) => { if (!first) return get(o); first = false;
      return new Promise((_, no) => { window.__sheet = () => no(new DOMException('the person closed it', 'NotAllowedError')); }); };
  })();` });
  const card = () => b.evaluate(() => {
    const x = document.querySelector('.auth-card .stack button');
    return x ? `"${x.textContent.trim()}" ${x.disabled ? 'disabled' : 'enabled'}` : `no button; the page reads "${document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 200)}"`;
  });
  const paints = () => b.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(() => setTimeout(r))); });
  for (const [how, drop] of [['a cold open', true], ['a reload whose sign-in the server refuses', false]]) {
    await b.call('Page.navigate', { url: `${URL_}healthz` });
    await until(() => b.evaluate(() => location.pathname === '/healthz' && document.readyState === 'complete'));
    // Cold: no session at all. Refused: the page still holds one, and the server no longer knows it.
    await b.evaluate((cold) => {
      if (cold) return sessionStorage.clear();
      for (const k of Object.keys(sessionStorage).filter(x => x.startsWith('gf.session'))) {
        const s = JSON.parse(sessionStorage.getItem(k));
        sessionStorage.setItem(k, JSON.stringify({ ...s, t: [...s.t].reverse().join('') }));
      }
    }, drop);
    await b.call('Page.navigate', { url: URL_ });
    await until(() => b.evaluate(() => !!window.__sheet && !!document.querySelector('.auth-card')));
    await paints();
    is(`${how}: Touch ID comes up by itself, and the button says so`, '"Unlocking…" disabled', await card());
    await b.evaluate(() => window.__sheet());
    await until(async () => (await card()) === '"Unlock with Touch ID" enabled');
    is('...closed without a finger, the button is there to press', '"Unlock with Touch ID" enabled', await card());
    await click('Unlock with Touch ID');
    is('...and a tap on it opens the app', 'in', await until(async () => (await page()).in) ? 'in' : await card());
  }
} finally {
  await b.close();
}
done(0);
