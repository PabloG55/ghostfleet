// A REQUEST UNDER ANOTHER SHEET TAKES NO ANSWER, AND WAITS AGAIN WHEN THE SHEET GOES (web/ui/ui.jsx
// useStill, useCover), in a headless Chrome at 390x844 with touch and at 1280x800 with a mouse, over the
// demo data.
//
// WHAT IT IS FOR. A permission request had been open and ready for minutes when a session's request for a
// secret came up over it. The tap that declined the secret, or saved it, was followed by another on the same
// spot, and under the button was the request's Yes: with a command of 14 lines on a desk, or 18 on a phone,
// it was given. And the chat's keys 1, 2 and 3 are heard from anywhere on the page, so a secret typed before
// its box had the focus said Yes to a command nobody could see.
//
// WHAT IS ASKED, of every place that holds a request, each with something drawn over it:
//   - covered, Enter and Space on its answer give none;
//   - 45 presses 65 ms apart where its answer stands, while what covers it goes: no answer. Then ONE tap
//     after a pause: one answer, the right one;
//   - uncovered, it waits 1.5 s, and the first frame without the cover already draws it waiting.
// And of the chat's own request, which has keys:
//   - no key answers it while it is covered; once uncovered the keys wait as the taps do; a key typed in the
//     secret's box reaches the box;
//   - it is never stuck: however the cover went (declined, saved, expired, answered on another device, a
//     notice put away, a picture closed), one tap after a pause answers it once.
// And that covered means DRAWN ABOVE THIS ONE: the request on top takes its answer with others under it,
// also where the page's order says the opposite (on a phone the assistant's panel is a layer of its own); a
// sheet that goes from under a request starts no wait, nor does one that goes with no request under it.
//
// The client is the one built, with a few lines more (sheets-wait-check.mjs says how), the presses are real,
// and their gaps are measured in the page: a run in which the finger paused is made again.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<chat|hold>-<width>-<covered|uncovered>.png), if anywhere. ONLY_W=390: one width.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
const TAPS = 45, EVERY_MS = 65, PAUSED_MS = 600;

const LINES = {
  'api.js': [
    ['export async function getNotices() {', 'if (window.__top) return window.__top.notices();'],
    ['export async function answerNotice(id, answer, assertion = null) {', 'if (window.__top) return window.__top.answer(id, answer);'],
    ['export async function getSecrets() {', 'if (window.__top) return window.__top.secrets();'],
    ['export async function answerSecret(body) {', "if (window.__top) return window.__top.answer(body.id, body.decline ? 'decline' : body.value);"],
    ['export async function attach(project, session, file) {', "if (window.__top) return { ok: true, path: '/tmp/plan.png' };"],
    ['export async function ghostVerb(verb, body, assertion = null) {', 'if (window.__top) return window.__top.verb(verb, body);'],
  ],
  'phone.js': [['passkeySetup: {', null, '...window.__top?.team,']],
};
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-covered-wait-'));
process.on('exit', () => fs.rmSync(site, { recursive: true, force: true }));
for (const f of fs.readdirSync(WEB)) {
  if (!LINES[f]) { fs.symlinkSync(path.join(WEB, f), path.join(site, f)); continue; }
  let s = fs.readFileSync(path.join(WEB, f), 'utf8');
  for (const [at, after, before = ''] of LINES[f]) {
    if (s.split(at).length !== 2) { console.error(`covered-wait-check: web/${f} has no one place that reads "${at}"`); process.exit(1); }
    s = s.replace(at, () => `${before}${at}${after ? `\n  ${after}` : ''}`);
  }
  fs.writeFileSync(path.join(site, f), s);
}

// ── the requests, and what covers them ───────────────────────────────────────────────────────────
const T0 = 1787354400, LATER = 4102444800000;
const lines = (n) => Array.from({ length: n }, (_, i) => `pnpm --filter billing-svc run step-${i + 1}`).join(' && \\\n');
const YES = { n: '1', label: 'Yes' }, NO = (n) => ({ n, label: 'No, and tell Claude what to do differently (esc)' });
const prompt = (n, options = [YES, { n: '2', label: "Yes, and don't ask again for pnpm commands in this project" }, NO('3')]) => ({ kind: 'permission', agent: 'claude', tool: 'Bash command', command: lines(n), question: 'Do you want to proceed?', options, fingerprint: 'under' });
const SECRET = { id: 'top', name: 'ACME_API_KEY', session: 'api-fix', sock: 'acme-api', why: 'Run the import against billing-svc.', host: 'desk', expires: LATER };
const PASSKEY = { id: 'under', name: 'phone-2', kind: 'phone', how: 'pair', at: T0 };
const PROPOSAL = { id: 'under', tool: 'fleet_stop', summary: 'stop toolbox/master', ts: T0 * 1000, granted: null };
const OFFER = { id: 'under', from: { id: 'u2', name: 'Robin' }, ghost: { slug: 'under', name: 'Invoice Wren' }, expires: LATER, what: { skills: [], routines: [], rules: [], allows: [] } };
const HOLD = { id: 'under', at: T0 + 600, state: null, ran: false, acts: [{ kind: 'http', method: 'POST', host: 'acme-api.example', path: '/v1/invoices', reasons: ['send'] }] };
const ASK = { id: 'under', at: T0 + 600, q: 'Which day should the summary go out?', choices: ['Monday', 'Friday'] };
const CHAT = '/p/acme-api/s/api-fix', GHOST = '/ghosts/steady-heron';
// `on`: its answers, the first being the one pressed; `gives`: what that one sends.
const UNDER = {
  chat: { said: "a chat's permission request", route: CHAT, stub: { prompt: prompt(3) }, on: '.session [role=dialog] .ask .opt', gives: 'under=1' },
  list: { said: 'the list of permission requests', route: '/', stub: { asks: [{ project: 'acme-api', session: 'api-fix', since_ago: 480, prompt: prompt(3) }] }, open: '.asks-fold', on: '.asks-list .ask .opt', gives: 'under=1' },
  proposals: { said: "the assistant's proposals", route: '/', stub: { pending: [PROPOSAL] }, on: '.as-ask-btns button', gives: 'under=yes' },
  passkey: { said: 'a new passkey', route: '/', stub: { passkeys: [PASSKEY] }, on: '.notice-answers button', gives: 'under=mine' },
  offer: { said: 'a shared ghost', route: GHOST, stub: { offers: [OFFER] }, on: '.ghost-share > footer button', last: true, gives: 'under=accept' },
  hold: { said: "a ghost's held call", route: GHOST, stub: { holds: [HOLD] }, on: '.ghost-hold-answers button', gives: 'under=once' },
  ask: { said: "a ghost's question", route: GHOST, stub: { ghostAsks: [ASK] }, on: '.ghost-picks button', gives: 'under=Monday' },
  secret: { said: 'a session that needs a secret, under a picture', route: CHAT, picture: true, stub: { keys: [{ ...SECRET, id: 'under' }] }, on: '.secret-decline', gives: 'under=decline' },
};

const install = () => {
  const real = window.fetch.bind(window), wait = (ms) => new Promise(r => setTimeout(r, ms));
  const S = window.__top = { prompt: null, asks: [], pending: [], passkeys: [], keys: [], offers: [], holds: [], ghostAsks: [], hold: {}, sent: [], presses: [], on: null, lost: 0 };
  try { Object.assign(S, JSON.parse(sessionStorage.getItem('top.stub') || '{}')); } catch {}
  const json = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  const read = async (key) => { while (S.hold[key]) await wait(20); return S[key].slice(); };
  S.answer = async (id, answer) => { S.sent.push(`${id}=${answer}`); await wait(60); for (const k of ['passkeys', 'keys', 'offers']) S[k] = S[k].filter(x => x.id !== id); return { ok: true, text: 'Done.' }; };
  S.notices = async () => ({ ok: true, notices: await read('passkeys') });
  S.secrets = async () => ({ pending: await read('keys'), secrets: [] });
  S.verb = async (verb, body) => {
    await wait(30);
    const x = [...S.holds, ...S.ghostAsks].find(y => y.id === body.id);
    if (verb === 'hold-answer') { S.sent.push(`${body.id}=${body.answer}`); x.state = body.answer; return { ok: true, hold: { ...x } }; }
    if (verb === 'ask-answer') { S.sent.push(`${body.id}=${body.skip ? 'skip' : body.text}`); x.answered = { kind: 'text', text: body.text }; return { ok: true, ask: { ...x } }; }
    return { ok: true };
  };
  S.team = { share: { offers: async () => ({ incoming: await read('offers'), sent: [] }), accept: (id) => S.answer(id, 'accept'), decline: (id) => S.answer(id, 'decline') } };
  // Everything that was answered, whichever way it left.
  S.all = () => { const log = (tool) => (window.__fixtureAudit?.() || []).filter(r => r.tool === tool).map(r => r.args).reverse();
    return [...log('fleet_answer').map(a => `${a.expect}=${a.text}`), ...log('jarvis_confirm').map(a => `${a.id}=${a.answer}`), ...S.sent]; };
  window.fetch = async (url, opts) => {
    const u = String(url), base = async () => (await real(url, opts)).json();
    if (/fixtures\/asks\.json/.test(u)) return json({ ok: true, asks: S.asks });
    if (/fixtures\/jarvis\.json/.test(u)) return json({ ...await base(), pending: await read('pending') });
    if (/fixtures\/pane-acme-api-api-fix\.json/.test(u)) return json({ ...await base(), prompt: S.all().some(x => x.startsWith('under=')) ? null : S.prompt });
    if (/fixtures\/ghosts\.json/.test(u) && (S.holds.length || S.ghostAsks.length)) { const j = await base(), g = j.ghosts[0]; Object.assign(g, { status: 'ready', holds: S.holds, asks: S.ghostAsks }); g.card.status = 'ready'; return json(j); }
    return real(url, opts);
  };
  S.live = (n) => !n.disabled && n.getAttribute('aria-disabled') !== 'true';
  S.buttons = () => (S.on ? [...document.querySelectorAll(S.on)].filter(n => !n.closest('[data-leaving]')) : []);
  // THE FINGER IS HELD UP WHERE IT WOULD LEAVE THE PAGE (asks-wait-check.mjs): on neither a sheet, a picture
  // nor the request itself, once it is answered.
  const spare = (n) => !n.closest?.('[aria-modal=true], .scrim') && !(S.on && n.closest?.(S.on));
  for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend', 'mousedown', 'mouseup', 'click']) {
    addEventListener(type, (e) => { if (S.drumming && spare(e.target)) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
  }
  addEventListener('pointerdown', () => S.presses.push(performance.now()), true);
  // When the answers became ready, how often they stopped being, and what the first frame without the cover
  // drew. The cover's going is noted as its node is taken out, whoever takes it.
  let was = false;
  const look = () => {
    const bs = S.buttons(), now = bs.length > 0 && bs.every(S.live);
    if (now && !was) S.liveAt = performance.now();
    if (!now && was && bs.length) S.lost++;
    was = now;
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] });
  const out = Node.prototype.removeChild, put = Node.prototype.insertBefore;
  const COVER = '.viewer, .scrim';
  const gone = (n) => { if (!S.watch || S.goneAt || n.nodeType !== 1) return; const c = n.matches(COVER) ? n : n.querySelector(COVER); if (!c || c.querySelector(S.on)) return;
    S.goneAt = performance.now(); S.liveAt = 0; requestAnimationFrame(() => { S.first = S.buttons().map(S.live); }); };
  Node.prototype.removeChild = function (n) { const o = out.call(this, n); gone(n); return o; };
  const rm = Element.prototype.remove;
  Element.prototype.remove = function () { rm.call(this); gone(this); };
  Node.prototype.insertBefore = function (n, r) { const o = put.call(this, n, r); if (n.isConnected && S.on && !S.cameAt && n.nodeType === 1 && (n.matches(S.on) || n.querySelector(S.on))) S.cameAt = performance.now(); return o; };
};

const srv = await serveDir(site);
let b = null;
try {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]].filter(x => !process.env.ONLY_W || String(x[0]) === process.env.ONLY_W)) {
    b = await launch({ width: w, height: h, scale: 2, mobile: touch });
    if (touch) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 200; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(40); } return null; };
    const settled = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // For what a row stands on: a cover that never opened would make its row pass, or fail, for nothing.
    const must = async (what, fn, ...a) => { const v = await until(fn, ...a); if (!v) throw new Error(`covered-wait-check: ${w}: ${what} never came; on screen: ${await b.evaluate(() => [...document.querySelectorAll('[role=dialog]')].map(n => n.getAttribute('aria-label')).join(' | ') || 'no dialog')}`); return v; };
    let page = 0;
    const load = async (stub, route) => {
      if (!page) { await b.call('Page.navigate', { url: `${srv.base}/?0` }); await until(() => document.readyState === 'complete'); }
      await b.evaluate((s) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); sessionStorage.setItem('top.stub', s); return true; }, JSON.stringify(stub));
      page++;
      await b.call('Page.navigate', { url: `${srv.base}/?${page}#${route}` });
      await until((n, l) => { if (location.search !== `?${n}`) return false; const x = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); x?.click(); return !!x; }, page, en['lock.bypass']);
      await must('the app', () => !!document.querySelector('.app'));
    };
    const tap = async (p) => {
      if (!p) return;
      if (touch) {
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    const NAMED = { Enter: ['Enter', 13, '\r'], Space: [' ', 32, ' '], Escape: ['Escape', 27, ''] };
    const key = async (k) => { const [name, code, text] = NAMED[k] || [k, k.charCodeAt(0), k]; for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: name, code: k, windowsVirtualKeyCode: code, ...(type === 'keyDown' && text ? { text } : {}) }); };
    const middle = (sel, last = false) => b.evaluate((s, l) => { const all = [...document.querySelectorAll(s)].filter(n => !n.closest('[data-leaving]')), n = l ? all.at(-1) : all[0], r = n?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }, sel, last);
    const under = async () => (await b.evaluate(() => __top.all())).filter(x => x.startsWith('under='));
    const top = async () => (await b.evaluate(() => __top.all())).filter(x => x.startsWith('top='));
    const ready = () => until(() => { const n = __top.buttons(); return n.length > 0 && n.every(__top.live); });
    const shot = async (name) => { if (!shots) return; const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64')); };
    const secretUp = async () => { await must('the secret sheet', () => !!document.querySelector('.secret-decline')); await settled(); };
    const secretReady = () => until(() => { const n = document.querySelector('.secret-decline'); return !!n && __top.live(n); });
    const type = async (text) => { await tap(await middle('#fleet-secret-value')); await until(() => document.activeElement?.id === 'fleet-secret-value'); for (const c of text) await key(c); };
    // Saved from the page: no press of its own, so the finger that is tapping somewhere else is the only one.
    const save = () => { const n = document.querySelector('#fleet-secret-value'); n.value = 'v'; n.form.requestSubmit(); return true; };

    // The request up and ready, with nothing over it: then covered, by a secret's sheet unless it says else.
    const uncovered = async (k, more = {}) => {
      await load({ ...k.stub, ...more, on: k.on, hold: { keys: true, ...more.hold } }, k.route);
      if (k.open) { await must('the line that opens it', (s) => !!document.querySelector(s), k.open); await b.evaluate((s) => { document.querySelector(s).click(); return true; }, k.open); }
      if (!k.picture) { if (!await ready()) throw new Error(`covered-wait-check: ${w}: ${k.said} never came up ready`); await settled(); }
    };
    const cover = async (secret = SECRET) => { await b.evaluate((x) => { __top.keys = [x]; __top.hold = {}; return true; }, secret); await secretUp(); };
    // A picture of the owner's own, attached and opened: the one thing drawn over a secret's sheet everywhere.
    const picture = async () => {
      await must('the box', () => !!document.querySelector('.composer textarea'));
      await b.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30);
        const d = new DataTransfer(); d.items.add(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'plan.png', { type: 'image/png' }));
        document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true;
      });
      await must('the attached picture', () => !!document.querySelector('.composer .att-view:not(.att-why)')); await b.evaluate(() => { document.querySelector('.composer .att-view').click(); return true; });
      await must('the picture, open', () => !!document.querySelector('.viewer')); await settled();
    };
    const covered = async (k, more = {}) => {
      await uncovered(k, more);
      if (!k.picture) return cover();
      await picture(); await b.evaluate(() => { __top.hold = {}; return true; }); if (!await ready()) throw new Error(`covered-wait-check: ${w}: ${k.said} never came up ready`); return settled();
    };
    // How the cover goes with nobody pressing where the request's answer is.
    const going = (k) => (k.picture ? () => { document.querySelector('.viewer-x')?.click(); return true; } : save);
    const drum = async (p, during = null) => {
      await b.evaluate(() => { __top.presses.length = 0; __top.drumming = true; return true; });
      for (let i = 0; i < TAPS; i++) { const t0 = Date.now(); if (during && i === 15) await b.evaluate(during); await tap(p); await sleep(Math.max(0, EVERY_MS - (Date.now() - t0))); }
      return b.evaluate((max) => { __top.drumming = false; const at = __top.presses; return at.length > 0 && at.every((t, i) => !i || t - at[i - 1] < max); }, PAUSED_MS);
    };
    const steady = async (go) => { for (let i = 0; i < 3; i++) { const r = await go(); if (r) return r; } return { answered: 'three runs, and the finger paused in each' }; };
    // The finger stops, the owner reads, and taps once.
    const deliberate = async (k) => { if (!await ready()) return `never ready: ${await b.evaluate(() => `${__top.buttons().length} answers, ${__top.buttons().filter(__top.live).length} ready`)}`; await settled(); const was = (await under()).length; await tap(await middle(k.on, k.last)); await sleep(350); return (await under()).slice(was); };
    const watch = () => b.evaluate(() => { Object.assign(__top, { watch: true, goneAt: 0, liveAt: 0, first: null, lost: 0 }); return true; });
    // Ready so long after the cover went; the first frame without it.
    const waited = async () => { const ms = await until(() => (__top.goneAt && __top.liveAt > __top.goneAt ? Math.round(__top.liveAt - __top.goneAt) : 0)); return ms >= 1450 && ms < 2600 ? 'yes' : `no: ${ms} ms`; };

    // ── every place that holds a request ─────────────────────────────────────────────────────────
    for (const [kind, k] of Object.entries(UNDER)) {
      const n = `${w}, ${k.said}`;
      const r = await steady(async () => {
        await covered(k); const p = await middle(k.on, k.last);
        if (!await drum(p, going(k))) return null;
        return { answered: await under(), one: await deliberate(k) };
      });
      is(`${n}, covered: 45 taps where its answer stands, while what covers it goes, answer nothing`, [], r.answered);
      is(`${n}, covered: ...then one tap after a pause answers it, once`, [k.gives], r.one ?? null);
      if (shots && ['chat', 'hold'].includes(kind)) {
        await covered(k); await shot(`${kind}-${w}-covered`);
        await b.evaluate(going(k)); await until(() => !document.querySelector('.scrim .secret-form'));
        await b.evaluate(() => { __top.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
        await settled(); await sleep(250); await shot(`${kind}-${w}-uncovered`);
      }
      await covered(k);
      for (const x of ['Enter', 'Space']) { await b.evaluate((q, l) => { const all = document.querySelectorAll(q); all[l ? all.length - 1 : 0]?.focus(); return true; }, k.on, !!k.last); await key(x); }
      await sleep(200); const pressed = await under();
      is(`${n}, covered: Enter and Space with the focus on its answer answer nothing`, [], pressed);
      if (pressed.length) await covered(k);
      await watch(); await b.evaluate(going(k)); await must('the first frame without the cover', () => __top.first);
      is(`${n}, uncovered: the first frame already draws its answers waiting`, [true, false], await b.evaluate(() => [__top.first.length > 0, __top.first.some(Boolean)]));
      is(`${n}, uncovered: it waits 1.5 s`, 'yes', await waited());
    }

    // ── the button that was over the Yes ─────────────────────────────────────────────────────────
    const TALL = touch ? { ...UNDER.chat, stub: { prompt: prompt(18, [YES, NO('2')]) } } : { ...UNDER.chat, stub: { prompt: prompt(14) } };
    for (const [label, sel, sends] of [[en['secrets.decline'], '.secret-decline', 'top=decline'], [en['common.save'], '.secret-request footer button[type=submit]', 'top=v']]) {
      const n = `${w}, a Yes right under the secret's "${label}"`;
      const r = await steady(async () => {
        await covered(TALL); await secretReady(); await settled();
        // Where the two overlap: a Yes and the button over it.
        const p = await b.evaluate((s, on) => {
          const a = document.querySelector(s).getBoundingClientRect();
          for (const o of [...document.querySelectorAll(on)].filter(x => /^\d?\s*Yes/.test(x.textContent.trim()))) {
            const q = o.getBoundingClientRect(), y = [Math.max(a.top, q.top), Math.min(a.bottom, q.bottom)], x = [Math.max(a.left, q.left), Math.min(a.right, q.right)];
            if (y[1] - y[0] > 8 && x[1] - x[0] > 8) return { x: (x[0] + x[1]) / 2, y: (y[0] + y[1]) / 2 };
          }
          return null;
        }, sel, TALL.on);
        if (!p) return { answered: 'no Yes under the button', top: null };
        if (label === en['common.save']) await b.evaluate(() => { document.querySelector('#fleet-secret-value').value = 'v'; return true; });
        if (!await drum(p)) return null;
        return { answered: await under(), top: await top() };
      });
      is(`${n}: 45 taps on it answer the secret, once, and not the request`, [[sends], []], [r.top ?? null, r.answered]);
    }

    // ── keys ─────────────────────────────────────────────────────────────────────────────────────
    const chat = UNDER.chat;
    {
      const n = `${w}, ${chat.said}`;
      await covered(chat); await sleep(1600);
      for (const k of ['1', '2', '3']) await key(k);
      await sleep(200); is(`${n}, covered: the keys 1, 2 and 3 answer nothing`, [[], []], [await under(), await top()]);
      await covered(chat); await type('123');
      is(`${n}, covered: what is typed in the secret's box reaches the box, and answers nothing`, ['123', []], [await b.evaluate(() => document.querySelector('#fleet-secret-value').value), await under()]);
      await key('Enter'); await until(() => !document.querySelector('.secret-decline'));
      // ...and the finger is still on the keys when the sheet has gone.
      for (let i = 0; i < 30; i++) { await key(['1', '2', '3'][i % 3]); await sleep(50); }
      is(`${n}, uncovered: Enter in the box saved it, and 30 keys pressed as it went answer nothing`, [['top=123'], []], [await top(), await under()]);
      await ready(); await key('1'); await sleep(300);
      is(`${n}, uncovered: ...then one key after a pause answers it, once`, ['under=1'], await under());
      await uncovered(chat); await sleep(700); await key('2'); await sleep(300);
      is(`${n}, with nothing over it: a key answers it, once`, ['under=2'], await under());
    }

    // ── it is never stuck, however the cover went ────────────────────────────────────────────────
    const WAYS = {
      declined: async () => { await covered(chat); await secretReady(); await tap(await middle('.secret-decline')); },
      saved: async () => { await covered(chat); await type('v'); await key('Enter'); },
      expired: async () => { await uncovered(chat); await cover({ ...SECRET, expires: Date.now() + 2500 }); },
      'answered on another device': async () => { await covered(chat); await b.evaluate(() => { __top.keys = []; return true; }); },
      'a passkey notice put away': async () => { await uncovered(chat, { passkeys: [{ ...PASSKEY, id: 'top' }], hold: { passkeys: true } }); await b.evaluate(() => { __top.hold = { keys: true }; return true; }); await must('the notice', () => !!document.querySelector('.enrol-notice')); await settled(); await tap(await middle('[role=dialog]:has(.enrol-notice) > header .x')); },
    };
    for (const [how, go] of Object.entries(WAYS)) {
      await go(); await until(() => document.querySelectorAll('.scrim:not([data-leaving])').length === 1);
      await sleep(400);                    // the picture of it leaving is over the page, and takes a tap for itself
      const none = await under();
      is(`${w}, ${chat.said}, its cover gone (${how}): one tap after a pause answers it, once`, [[], ['under=1']], [none, await deliberate(chat)]);
    }

    // ── covered is drawn above THIS one ──────────────────────────────────────────────────────────
    {
      await covered(chat); await secretReady(); await b.evaluate(() => { __top.on = '.secret-decline'; return true; }); await sleep(100); await watch();
      await b.evaluate(() => { __top.prompt = null; return true; }); await until(() => !document.querySelector('.session [role=dialog]')); await sleep(200);
      is(`${w}, a request with another under it: the one under it goes, and it starts no wait`, [0, true], await b.evaluate(() => [__top.lost, __top.live(document.querySelector('.secret-decline'))]));
      await covered(chat); await secretReady(); await tap(await middle('.secret-decline')); await sleep(300);
      is(`${w}, a request with another under it: it takes its answer, once`, ['top=decline'], await top());

      // A proposal in the assistant's panel, and a secret: on a phone the panel is over everything, at a desk
      // it stands beside the page and the secret, which comes later, is over it.
      await load({ keys: [SECRET], pending: [PROPOSAL], hold: { pending: true }, on: '.as-ask-btns button' }, CHAT); await secretUp(); await secretReady();
      await b.evaluate(() => { document.querySelector('.as-entry').click(); return true; }); await must('the panel', () => !!document.querySelector('.assistant'));
      await b.evaluate(() => { __top.hold = {}; return true; }); await ready(); await secretReady(); await settled(); await sleep(300);
      const first = await b.evaluate(() => { const n = document.elementsFromPoint(innerWidth / 2, innerHeight / 2).find(x => x.matches('.scrim')); return n?.querySelector('.secret-decline') ? 'the secret' : n?.querySelector('.as-ask') ? 'the proposal' : 'neither'; });
      is(`${w}, a proposal in the assistant's panel and a secret: which is drawn on top`, touch ? 'the proposal' : 'the secret', first);
      const [up, down] = touch ? ['.as-ask-btns button', '.secret-decline'] : ['.secret-decline', '.as-ask-btns button'];
      await b.evaluate((s) => { document.querySelector(s).click(); return true; }, down); await sleep(200);
      const held = await b.evaluate(() => __top.all());
      await tap(await middle(up)); await sleep(300);
      is(`${w}, a proposal in the assistant's panel and a secret: the one below takes nothing, and the one on top its answer, once`, [[], [touch ? 'under=yes' : 'top=decline']], [held, await b.evaluate(() => __top.all())]);
    }
    {
      // Closing a secret's sheet is a decline, and Esc closes whatever is open: not one that is covered.
      const k = UNDER.secret; await covered(k); await key('Escape'); await until(() => !document.querySelector('.viewer')); await sleep(200);
      is(`${w}, ${k.said}: Esc closes the picture and declines nothing`, [[], true], [await under(), await b.evaluate(() => !!document.querySelector('.secret-decline'))]);
    }

    // ── nothing under it, nothing waits ──────────────────────────────────────────────────────────
    {
      await load({ keys: [SECRET], on: chat.on }, CHAT); await secretUp();
      const off = () => [...document.querySelectorAll('.app [aria-disabled=true]')].filter(n => !n.closest('.scrim')).length, was = await b.evaluate(off);
      await b.evaluate(save); await until(() => !document.querySelector('.scrim:not([data-leaving])'));
      is(`${w}, a sheet that goes with no request under it: nothing on the page waits`, 0, await b.evaluate(off) - was);
      await b.evaluate((p) => { __top.prompt = p; __top.cameAt = 0; __top.liveAt = 0; return true; }, chat.stub.prompt); await ready();
      const ms = await b.evaluate(() => Math.round(__top.liveAt - __top.cameAt));
      is(`${w}, ...and the request that comes next waits 0.7 s, as one that arrives`, 'yes', ms >= 650 && ms < 1300 ? 'yes' : `no: ${ms} ms`);
    }
    {
      // What is typed to a ghost is not held by the wait, uncovered or not.
      const k = UNDER.ask; await covered(k); await b.evaluate(save); await until(() => !document.querySelector('.scrim:not([data-leaving])'));
      await b.evaluate(() => { document.querySelector('.ghost-ask-row input').focus(); return true; }); await b.call('Input.insertText', { text: 'Tuesday' }); const waiting = await b.evaluate(() => __top.buttons().some(__top.live)); await key('Enter'); await sleep(300);
      is(`${w}, ${k.said}, just uncovered: its choices wait, and an answer typed and sent with Enter does not`, [false, ['under=Tuesday']], [waiting, await under()]);
    }
    is(`${w}: no page error`, [], errors);
    await b.close(); b = null;
  }
} finally { if (b) await b.close(); srv.close?.(); for (const r of rows) console.log(r); }
