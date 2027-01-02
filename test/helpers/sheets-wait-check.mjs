// A TAP NOBODY AIMED NEVER ANSWERS THE OTHER SHEETS THAT OPEN BY THEMSELVES (web/ui/ui.jsx useStill), in a
// headless Chrome at 390x844 with touch and at 1280x800 with a mouse, over the demo data.
//
// WHAT IT IS FOR. asks-wait-check.mjs is the same fault in the permission requests; these are the three
// other places where a question comes up under a finger that was already tapping:
//   - a new passkey ("That was me", "Remove it"): the first clears the warning on every device and the
//     second signs a device out (web/ui/enrol-notice.jsx);
//   - a session that needs a secret: Decline, and with it every way of closing the sheet, because closing
//     it IS a decline. Its dark covers the whole page, so a tap anywhere answered (web/ui/secrets.jsx);
//   - a ghost a teammate shares: Accept, Decline (web/ui/ghosts.jsx OfferSheet).
// Each is asked by the same finger, 45 presses, 65 ms apart, on one spot: as the sheet arrives, and as the
// next one takes the place of the one just answered. What is read is the list of answers that left the page.
//   - and the other direction each time: the finger stops, the owner reads, and ONE tap gives exactly one
//     answer, the right one. What is typed (a secret, Enter) does not wait;
//   - the notice's ✕ answers nothing and WAITS ALL THE SAME: it did not, by a rule of this file, and a finger
//     already tapping put the warning away unread until the app was opened again;
//   - the answers are not ready in the very commit that draws them, read by a MutationObserver (which runs
//     before the paint), and they look and announce as not ready, the secret sheet's ✕ with them;
//   - the next one waits 1.5 s and not the 0.7 s of one that arrives on its own: the count is kept by what
//     draws the sheets, since each sheet is a new one.
//
// AT 1280 ONLY WHAT A MOUSE CAN SEE IS ASKED, a focused answer of each sheet and the colour, with the page's errors:
// every other row said there what it says at 390, in each of nine faults put into the wait.
//
// THE OTHER MEANING OF aria-disabled IS HERE TOO: the colour chosen in a ghost's introduction carries it, as
// a choice already made, and is the one that stays lit while the others are set back.
//
// THE CLIENT IS THE ONE BUILT, WITH TWO LINES MORE, served from a folder of links: web/api.js hands the
// notices, the secrets and their answers to this page's stub, and web/phone.js is given the member a shared
// ghost comes from, which only the Team app has. The sheets are the same files in both.
//
// The presses are real and their gaps are measured in the page, as in asks-wait-check.mjs: a run in which
// the finger paused for longer than the wait is made again, three times at most.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<passkey|secret|shared>-<width>-<waiting|ready>.png, colour-<width>.png), if anywhere.
// ONLY_W=390: one width.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));

const TAPS = 45, EVERY_MS = 65;
const PAUSED_MS = 600;            // a gap this long between two presses is a finger that paused
const JAM_MS = 150;               // how late the first frame comes in the rows that time a wait

// ── the client, with its two lines ───────────────────────────────────────────────────────────────
const LINES = {
  'api.js': [
    ['export async function getNotices() {', 'if (window.__sheets) return window.__sheets.notices();'],
    ['export async function answerNotice(id, answer, assertion = null) {', 'if (window.__sheets) return window.__sheets.answer(id, answer);'],
    ['export async function getSecrets() {', 'if (window.__sheets) return window.__sheets.secrets();'],
    ['export async function answerSecret(body) {', "if (window.__sheets) return window.__sheets.answer(body.id, body.decline ? 'decline' : body.value);"],
  ],
  'phone.js': [['passkeySetup: {', null, '...window.__sheets?.team,']],
};
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-sheets-wait-'));
process.on('exit', () => fs.rmSync(site, { recursive: true, force: true }));
for (const f of fs.readdirSync(WEB)) {
  if (!LINES[f]) { fs.symlinkSync(path.join(WEB, f), path.join(site, f)); continue; }
  let s = fs.readFileSync(path.join(WEB, f), 'utf8');
  for (const [at, after, before = ''] of LINES[f]) {
    if (s.split(at).length !== 2) { console.error(`sheets-wait-check: web/${f} has no one place that reads "${at}"`); process.exit(1); }
    s = s.replace(at, () => `${before}${at}${after ? `\n  ${after}` : ''}`);
  }
  fs.writeFileSync(path.join(site, f), s);
}

// ── what is asked ────────────────────────────────────────────────────────────────────────────────
const T0 = 1787354400;
const passkey = (id, name) => ({ id, name, kind: 'phone', how: 'pair', at: T0 });
const secret = (id, name) => ({ id, name, session: 'api-fix', sock: 'acme-api', why: 'Run the import against billing-svc.', host: 'desk', expires: 4102444800000 });
const shared = (id, name) => ({ id, from: { id: 'u2', name: 'Robin' }, ghost: { slug: id, name }, expires: 4102444800000, what: { skills: [], routines: [], rules: [], allows: [] } });
// `first` and `next`: the answer the finger is on, by its words; `sends`: what that is on the wire. `next`
// is where the finger stands in the one that follows, which for the passkeys is reached by Next.
const KINDS = {
  passkey: { route: '/', list: 'passkeys', two: [passkey('n1', 'phone-2'), passkey('n2', 'tablet')], arrive: en['notice.mine'], arriveSends: 'mine', follow: en['notice.remove'], followSends: 'remove', said: 'a new passkey' },
  secret: { route: '/', list: 'keys', two: [secret('s1', 'ACME_API_KEY'), secret('s2', 'BILLING_SVC_KEY')], arrive: en['secrets.decline'], arriveSends: 'decline', follow: en['secrets.decline'], followSends: 'decline', said: 'a session that needs a secret' },
  shared: { route: '/ghosts/steady-heron', list: 'offers', two: [shared('o1', 'Invoice Wren'), shared('o2', 'Summary Finch')], arrive: en['ghosts.offer.accept'], arriveSends: 'accept', follow: en['ghosts.offer.decline'], followSends: 'decline', said: 'a shared ghost' },
};

// In the page before any of its own code.
const install = () => {
  const real = window.fetch.bind(window);
  const S = window.__sheets = { passkeys: [], keys: [], offers: [], setup: null, locked: null, hold: false, sent: [], opened: 0, presses: [], drawn: {}, jam: 0 };
  try { Object.assign(S, JSON.parse(sessionStorage.getItem('sheets.stub') || '{}')); } catch {}
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const read = async (key) => { while (S.hold) await wait(30); return S[key].slice(); };
  S.answer = async (id, answer) => {
    S.sent.push(`${id}=${answer}`); await wait(60);
    for (const k of ['passkeys', 'keys', 'offers']) S[k] = S[k].filter(x => x.id !== id);
    return { ok: true, text: 'Done.' };
  };
  S.notices = async () => ({ ok: true, notices: await read('passkeys') });
  S.secrets = async () => ({ pending: await read('keys'), secrets: [] });
  const subs = new Set();
  S.team = {
    share: { offers: async () => ({ incoming: await read('offers'), sent: [] }), accept: (id) => S.answer(id, 'accept'), decline: (id) => S.answer(id, 'decline') },
    // Whose Claude a new ghost waits for: with none, the lock stands where Accept will.
    ...(S.locked === null ? {} : { ghostGate: { get: () => ({ blocked: S.locked, held: true }), subscribe: (f) => { subs.add(f); return () => subs.delete(f); }, open: () => { S.opened++; }, label: () => 'Connect Claude first', hint: () => '' } }),
  };
  S.unlock = () => { S.locked = false; for (const f of subs) f(); };
  window.fetch = async (url, opts) => {
    if (S.setup && /fixtures\/ghosts\.json/.test(String(url))) {
      const j = await (await real(url, opts)).json();
      Object.assign(j.ghosts[0], { setup: S.setup });
      return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    // The demo's own proposals open a sheet too, which would lie under these.
    if (/fixtures\/jarvis\.json/.test(String(url))) return new Response(JSON.stringify({ ...await (await real(url, opts)).json(), pending: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return real(url, opts);
  };
  // THE FINGER IS HELD UP WHERE THERE IS NO SHEET, decided as it lands (asks-wait-check.mjs says why): on the
  // page it would leave for another one. Beside a sheet too, for the two that a tap there only puts away
  // unread. Not for the secret's, where that tap is the fault.
  const spare = (n) => !document.querySelector('[role=dialog]') || (n.classList?.contains('scrim') && !n.closest('.secret-request'));
  for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend', 'mousedown', 'mouseup', 'click']) {
    addEventListener(type, (e) => { if (S.drumming && spare(e.target)) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
  }
  addEventListener('pointerdown', () => S.presses.push(performance.now()), true);
  S.live = (n) => !n.disabled && n.getAttribute('aria-disabled') !== 'true';
  // What answers: the notice's two, the secret's Decline and its ✕, the offer's Accept and Decline.
  S.buttons = () => [...document.querySelectorAll('[role=dialog] :is(.notice-answers button, .secret-decline, .ghost-share > footer button:not(.is-blocked)), .secret-request [role=dialog] > header .x')];
  S.id = () => { const n = document.querySelector('[role=dialog] :is(.notice-name, code.secret-name)') || document.querySelector('[role=dialog]:has(.ghost-share) > header h2'); return n ? n.textContent.trim() : ''; };
  const look = () => {
    const on = S.buttons().length > 0 && S.buttons().every(S.live);
    if (on && !S.on) S.liveAt = performance.now();
    S.on = on;
    const id = S.id();
    if (!id || !S.buttons().length || S.drawn[id]) return;
    const at = performance.now();
    S.drawn[id] = { at, live: S.buttons().filter(S.live).length };
    if (S.jam) { const ms = S.jam; S.jam = 0; queueMicrotask(() => { while (performance.now() - at < ms); }); }
  };
  // Noted as the sheet is put in the page, before the hook starts counting, so a wait timed from here never
  // reads less than it was, however late the first frame comes. `jam` makes it late.
  const put = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function (n, r) { const o = put.call(this, n, r); if (n.isConnected && n.querySelector?.('[role=dialog]')) look(); return o; };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] });
};

const srv = await serveDir(site);
let b = null;
try {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]].filter(x => !process.env.ONLY_W || String(x[0]) === process.env.ONLY_W)) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile: touch }));
    if (touch) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 160; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(50); } return null; };
    const settled = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // A clean page each time, in English, past the lock.
    let page = 0;
    const load = async (stub, route = '/') => {
      if (!page) { await b.call('Page.navigate', { url: `${srv.base}/?0` }); await until(() => document.readyState === 'complete'); }
      await b.evaluate((s) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); sessionStorage.setItem('sheets.stub', s); return true; }, JSON.stringify(stub));
      page++;
      await b.call('Page.navigate', { url: `${srv.base}/?${page}#${route}` });
      await until((n, l) => { if (location.search !== `?${n}`) return false; const x = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); x?.click(); return !!x; }, page, en['lock.bypass']);
      await until(() => !!document.querySelector('.app'));
    };
    // A button that is not there is not pressed: the row that needed it says so.
    const tap = async (p) => {
      if (!p) return;
      if (touch) {
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    const key = async (k, code, text) => { for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, ...(type === 'keyDown' && text ? { text } : {}) }); };
    const sent = () => b.evaluate(() => __sheets.sent.slice());
    const drawn = (id) => b.evaluate((i) => Object.entries(__sheets.drawn).find(([k]) => k.includes(i))?.[1].live ?? 'never drawn', id);
    const up = (id) => until((i) => __sheets.id().includes(i) && __sheets.buttons().length > 0, id);
    const ready = () => until(() => { const n = __sheets.buttons(); return n.length > 0 && n.every(__sheets.live); });
    const middle = (label) => b.evaluate((l) => {
      const n = [...document.querySelectorAll('[role=dialog] button')].find(x => x.textContent.trim() === l || x.getAttribute('aria-label') === l), r = n?.getBoundingClientRect();
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }, label);
    // Where a button stands once nothing is moving.
    const spot = async (label) => { await settled(); return middle(label); };
    // The finger stops, the owner reads what is there, and taps once.
    const deliberate = async (label) => {
      if (!await ready()) return `never ready: ${await b.evaluate(() => `${document.querySelector('[role=dialog]')?.getAttribute('aria-label') || 'no sheet'}, ${__sheets.buttons().length} answers, ${__sheets.buttons().filter(__sheets.live).length} ready, at ${location.hash || '#/'}`)}`;
      const p = typeof label === 'string' ? await spot(label) : label;
      if (!p) return 'no answer to press';
      const was = (await sent()).length;
      await tap(p); await sleep(300);
      return (await sent()).slice(was);
    };
    // The finger that does not stop. `false` when a press came long enough after the one before it, or after
    // the sheet it landed on was drawn, to be a deliberate one. `aimed`: the first press is, by the scenario.
    const drum = async (p, { aimed = false, during = null } = {}) => {
      await b.evaluate(() => { __sheets.presses.length = 0; __sheets.drumming = true; return true; });
      for (let i = 0; i < TAPS; i++) {
        const t0 = Date.now();
        if (during && i === 15) await b.evaluate(during);
        await tap(p); await sleep(Math.max(0, EVERY_MS - (Date.now() - t0)));
      }
      return b.evaluate((max, first) => {
        __sheets.drumming = false;
        const seen = Object.values(__sheets.drawn).map(d => d.at), at = __sheets.presses;
        return at.length > 0 && at.every((t, i) => (first && !i) || t - Math.max(at[i - 1] || 0, ...seen.filter(d => d <= t)) < max);
      }, PAUSED_MS, aimed);
    };
    const steady = async (go) => { for (let i = 0; i < 3; i++) { const r = await go(); if (r) return r; } return { answered: 'three runs, and a press in each came late enough to be a deliberate one' }; };
    const release = () => { __sheets.hold = false; return true; };
    const shot = async (name) => { if (!shots) return; const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64')); };
    const picture = async (name) => {
      if (!shots) return;
      await b.evaluate(() => { __sheets.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
      await settled(); await sleep(150); await shot(`${name}-${w}-waiting`);
      await b.evaluate(() => { clearInterval(__sheets.keep); return true; });
      await ready(); await settled(); await shot(`${name}-${w}-ready`);
    };

    for (const [kind, k] of Object.entries(KINDS)) {
      const [one, two] = k.two, nameOf = (x) => x.name || x.ghost.name;
      const open = async (list, more = {}) => { await load({ [k.list]: list, ...more }, k.route); if (!more.hold) await up(nameOf(list[0])); };
      if (shots) { await open([one]); await picture(kind); }
      {
        // Focused while it waits, it keeps the focus, says it is not ready and looks it.
        await open([one]); await settled();
        const look = (label) => b.evaluate((l) => { const n = [...document.querySelectorAll('[role=dialog] button')].find(x => x.textContent.trim() === l || x.getAttribute('aria-label') === l); n.focus(); const s = getComputedStyle(n); return [document.activeElement === n, __sheets.live(n), Number(s.opacity) < 1, s.cursor]; }, label);
        const labels = kind === 'secret' ? [k.arrive, en['common.close']] : [k.arrive, k.follow];
        await b.evaluate(() => { __sheets.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
        await sleep(150);
        const waiting = [await look(labels[1]), await look(labels[0])];
        is(`${w}, ${k.said}: while its answers wait they keep the focus, are announced as not ready, are dimmed and say so to a mouse`, [[true, false, true, 'not-allowed'], [true, false, true, 'not-allowed']], waiting);
        await key('Enter', 13, '\r'); await sleep(100);
        const pressed = await sent();
        await b.evaluate(() => { clearInterval(__sheets.keep); return true; });
        await ready(); await settled();
        is(`${w}, ${k.said}: Enter on a focused one does not answer, and ready, none is dimmed`, [[], ['1', '1']], [pressed, await b.evaluate((ls) => ls.map(l => { const n = [...document.querySelectorAll('[role=dialog] button')].find(x => x.textContent.trim() === l || x.getAttribute('aria-label') === l); return n ? getComputedStyle(n).opacity : 'gone'; }), labels)]);
        await key('Enter', 13, '\r'); await sleep(300);
        is(`${w}, ${k.said}: ...and Enter answers it, once`, [`${one.id}=${k.arriveSends}`], await sent());
      }
      if (!touch) continue;
      await open([one]); await ready();
      const at = await spot(k.arrive);
      let underTaps;
      {
        const n = `${w}, ${k.said}, coming up under the taps`;
        const r = await steady(async () => {
          await open([one], { hold: true }); await sleep(300);
          if (!await drum(at, { during: release })) return null;
          return { drawn: await drawn(nameOf(one)), answered: await sent(), one: await deliberate(k.arrive) };
        });
        underTaps = r.drawn;
        is(`${n}: ${TAPS} taps where "${k.arrive}" stands answer nothing`, [], r.answered);
        is(`${n}: ...then one tap after a pause answers it, once`, [`${one.id}=${k.arriveSends}`], r.one);
      }
      {
        // The passkeys' two answers give way to Next, on the right: the finger is where both stand.
        const n = `${w}, ${k.said}, and the next one after it`;
        const r = await steady(async () => {
          await open([one, two]); await ready();
          let p = await spot(k.follow);
          if (kind === 'passkey') {
            const was = await b.evaluate((l) => { const q = [...document.querySelectorAll('[role=dialog] button')].find(x => x.textContent.trim() === l).getBoundingClientRect(); return [q.left, q.right, q.top, q.bottom]; }, k.follow);
            await tap(p); await until((l) => [...document.querySelectorAll('[role=dialog] button')].some(x => x.textContent.trim() === l), en['notice.next']);
            const q = await spot(en['notice.next']);
            if (!q) return { answered: `"${k.follow}" was not taken` };
            p = { x: q.x, y: Math.min(was[3] - 4, Math.max(was[2] + 4, q.y)) };
            if (!(p.x > was[0] && p.x < was[1])) return { answered: 'Next is not over the answer' };
            await open([one, two]); await ready(); await settled();
          }
          if (!await drum(p, { aimed: true })) return null;
          return { drawn: await drawn(nameOf(two)), answered: await sent(), one: await deliberate(k.follow) };
        });
        is(`${n}: none of its answers is ready when it is drawn`, 0, r.drawn);
        is(`${n}: ${TAPS} taps on "${k.follow}" answer the first and not the one that takes its place`, [`${one.id}=${k.followSends}`], r.answered);
        is(`${n}: ...then one tap after a pause answers it, once`, [`${two.id}=${k.followSends}`], r.one);
      }
      {
        const n = `${w}, ${k.said}`;
        await open([one, two], { jam: JAM_MS }); await ready();
        const waited = (id) => b.evaluate((i) => Math.round(__sheets.liveAt - Object.entries(__sheets.drawn).find(([x]) => x.includes(i))?.[1].at), id);
        const first = await waited(nameOf(one));
        is(`${n}: no answer is ready when it is drawn under the taps, and arriving on its own it waits 0.7 s`, [0, 'yes'], [underTaps ?? null, first >= 690 && first < 1400 ? 'yes' : `no: ${first} ms`]);
        await b.evaluate((ms) => { __sheets.jam = ms; return true; }, JAM_MS);
        await tap(await spot(k.follow));
        if (kind === 'passkey') { await until((l) => [...document.querySelectorAll('[role=dialog] button')].some(x => x.textContent.trim() === l), en['notice.next']); await tap(await spot(en['notice.next'])); }
        await up(nameOf(two)); await ready();
        const next = await waited(nameOf(two));
        is(`${n}: in the place of another it waits 1.5 s`, 'yes', next >= 1490 && next < 6000 ? 'yes' : `no: ${next} ms`);
      }

      if (kind === 'passkey') {
        // Its ✕ closes it unread, so it waits as the answers do. Held in its first moment as a finger that taps on
        // holds it, so a slow computer cannot turn the first press into one after a pause.
        const there = async () => [await b.evaluate(() => !!document.querySelector('[role=dialog]')), await sent()];
        await open([one, two]); await b.evaluate(() => { __sheets.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
        await tap(await spot(en['common.close'])); await sleep(200); const early = await there();
        await b.evaluate(() => { clearInterval(__sheets.keep); return true; });
        await until((l) => { const n = [...document.querySelectorAll('[role=dialog] button')].find(x => x.getAttribute('aria-label') === l); return !!n && __sheets.live(n); }, en['common.close']);
        await tap(await spot(en['common.close'])); await sleep(300);
        is(`${w}, ${k.said}: its ✕ pressed as it comes up leaves it open, and once it is ready closes it; neither press answers`, [[true, []], [false, []]], [early, await there()]);
      }

      if (kind === 'secret') {
        // Closing the sheet declines, so its ✕, a tap beside it and Esc are answers like the button. The page beside it
        // calls what the ✕ calls, and only the ✕ is asked.
        {
          const n = `${w}, ${k.said}, taps on its ✕`;
          await open([one]); await ready();
          const q = await spot(en['common.close']);
          const r = await steady(async () => {
            await open([one], { hold: true }); await sleep(300);
            if (!await drum(q, { during: release })) return null;
            return { answered: await sent(), up: await b.evaluate(() => !!document.querySelector('.secret-request [role=dialog]')), one: await deliberate(q) };
          });
          is(`${n}: ${TAPS} of them as it comes up decline nothing, and it stays`, [[], true], [r.answered, r.up]);
          is(`${n}: ...then one after a pause closes it, and declines it once`, ['s1=decline'], r.one);
        }
        const n = `${w}, ${k.said}, Esc`;
        await open([one], { hold: true }); await sleep(300); await b.evaluate(release); await up(nameOf(one));
        for (let i = 0; i < 20; i++) { await key('Escape', 27); await sleep(50); }
        is(`${n}: pressed over and over as it comes up it declines nothing`, [], await sent());
        await ready(); await key('Escape', 27); await sleep(300);
        is(`${n}: ...and once after a pause declines it, once`, ['s1=decline'], await sent());
        await open([one], { hold: true }); await sleep(300); await b.evaluate(release); await up(nameOf(one));
        await b.evaluate(() => { document.querySelector('#fleet-secret-value').focus(); return true; });
        await b.call('Input.insertText', { text: 'typed-by-hand' });
        const early = await b.evaluate(() => !__sheets.buttons().every(__sheets.live));
        await key('Enter', 13, '\r'); await sleep(200);
        is(`${w}, ${k.said}: a value typed and sent with Enter is not held by the wait`, [true, ['s1=typed-by-hand']], [early, await sent()]);
      }

      if (kind === 'shared') {
        {
          const n = `${w}, ${k.said}, Enter in the name of the copy`;
          await open([one]);
          await b.evaluate(() => { __sheets.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); document.querySelector('.ghost-share input').focus(); return true; });
          await sleep(150); await key('Enter', 13, '\r'); await sleep(150);
          is(`${n}: while Accept waits it does not accept`, [], await sent());
          await b.evaluate(() => { clearInterval(__sheets.keep); return true; });
          await ready(); await key('Enter', 13, '\r'); await sleep(200);
          is(`${n}: ...and after it, it does, once`, ['o1=accept'], await sent());
        }
        {
          // With no Claude of theirs yet, a lock stands where Accept will: tapped on, it opens that sheet, and
          // the Accept that takes its place is under the same finger, where the two overlap.
          const n = `${w}, ${k.said}, Accept in the lock's place`;
          const box = (label) => b.evaluate((l) => { const q = [...document.querySelectorAll('.ghost-share > footer button')].find(x => x.textContent.trim() === l)?.getBoundingClientRect(); return q ? [q.left, q.right, q.top, q.bottom] : null; }, label);
          const LOCK = 'Connect Claude first';
          await open([one]); await settled(); const yes = await box(k.arrive);
          const r = await steady(async () => {
            await open([one], { locked: true }); await ready(); await settled();
            const lock = await box(LOCK);
            if (!lock) return { answered: 'no lock' };
            const x = [Math.max(lock[0], yes[0]), Math.min(lock[1], yes[1])], y = [Math.max(lock[2], yes[2]), Math.min(lock[3], yes[3])];
            if (x[1] - x[0] < 4 || y[1] - y[0] < 4) return { answered: 'the lock and Accept share no spot' };
            if (!await drum({ x: (x[0] + x[1]) / 2, y: (y[0] + y[1]) / 2 }, { aimed: true, during: () => { __sheets.unlock(); return true; } })) return null;
            return { opened: await b.evaluate(() => __sheets.opened > 0), answered: await sent(), one: await deliberate(k.arrive) };
          });
          is(`${n}: the lock took taps at once, and ${TAPS} of them do not accept`, [true, []], [r.opened, r.answered]);
          is(`${n}: ...then one tap after a pause does, once`, ['o1=accept'], r.one);
        }
      }
    }

    // ── the colour chosen in a ghost's introduction ──────────────────────────────────────────────
    {
      const n = `${w}, a ghost's introduction, its colour chosen`;
      await load({ setup: { step: 'role', from: 'Ghost 2', name: 'Steady Heron', color: 'teal', at: [T0, T0 + 30, T0 + 60] } }, '/ghosts/steady-heron');
      await until(() => document.querySelectorAll('.ghost-chat .ghost-swatch').length > 3); await settled();
      const read = () => b.evaluate(() => {
        const all = [...document.querySelectorAll('.ghost-chat .ghost-swatch')], on = all.filter(x => x.classList.contains('on'));
        const s = (x) => getComputedStyle(x);
        return { on: on.map(x => [x.getAttribute('aria-disabled'), s(x).opacity]), rest: [...new Set(all.filter(x => !on.includes(x)).map(x => Number(s(x).opacity) < 0.5))], ring: on.map(x => [s(x).borderTopColor, s(x).backgroundColor].join(' ')) };
      });
      const r = await read();
      is(`${n}: it is announced as no longer to be picked, and stays lit`, [['true', '1']], r.on);
      is(`${n}: ...and every other one is set back`, [true], r.rest);
      await b.evaluate(() => { document.querySelector('.ghost-chat .ghost-swatches').scrollIntoView({ block: 'center' }); return true; });
      await sleep(200); await shot(`colour-${w}`);
      if (!touch) {
        const p = await b.evaluate(() => { const q = document.querySelector('.ghost-chat .ghost-swatch.on').getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; });
        await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }); await sleep(300);
        is(`${n}: under a mouse it keeps its ring`, r.ring, (await read()).ring);
      }
    }

    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
