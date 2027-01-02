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
//   - it is never stuck: when the cover was declined, when it was answered on another device and went with no
//     press at all, and when it was a notice put away, one tap after a pause answers it once.
// At 1280 the chat's request is asked all of it. Three more are asked the 45 presses there, for a fault of the wide
// layout alone: a new passkey, a secret under a picture and a ghost's held call.
// And that covered means DRAWN ABOVE THIS ONE: the request on top takes its answer with others under it,
// also where the page's order says the opposite (on a phone the assistant's panel is a layer of its own); a
// sheet that goes from under a request starts no wait, nor does one that goes with no request under it.
//
// The client is the one built, with a few lines more (sheets-wait-check.mjs says how), the presses are real,
// and their gaps are measured in the page: a run in which the finger paused is made again.
//
// AND OF THE PANELS (PART=panels), which are no sheets: on a phone the menu, the assistant and the list of
// tasks are drawn over the page, and over a request that comes up under them. The tap that shut the menu and
// the next one on the same spot said Yes, and so did the key 1 with any of the three open.
//   - the same of each: covered it takes nothing, it waits when the panel goes, and it is never stuck, however
//     it went (its button, the dark, Esc, another panel, the phone turned, the window made wider). At a desk
//     they are columns, and an answer that can be seen is taken;
//   - a request that comes up under something leaves the focus in the box being typed in, and so does one
//     that goes. On top, it takes the focus;
//   - the other keys that say yes from anywhere on the page (y to a question, a and r to a review) ask first
//     whether what they answer is on top;
//   - a question ("Stop the session") waits 1.5 s too once what was over it goes, for y and for a tap, and not
//     as it comes up: the owner's own press opened it, and the next one is taken at once;
//   - Esc closes the one on top, and only that one, in whichever order they came. From the moment it is in the
//     page, with nothing let through to what is under it.
//
// AND OF WHAT A PAGE HEARS AND KEEPS (PART=page):
//   - the Requests page: one tap on an option answers for good, so a card that comes up, moves up into the
//     place of the one just answered, or is pushed down by one that comes above it, waits as a request does,
//     and the person's own scroll starts no wait. So do the Explain sheet's options, once more when the
//     explanation arrives over them. The Reply window's Send, which the person opened, waits only after a cover.
//     At 1280 only the scroll (a wheel there) and the Send that is live at once are asked;
//   - a letter goes into a chat's message only when nothing is drawn over it, and a review's a, r and q answer
//     however the review was opened;
//   - a note on a review with no mark is there at the next visit, and marks nothing.
//
// AND OF WHAT IS NOT LOST OR SAID WRONGLY (PART=said):
//   - a new passkey's notice opens by itself, so a finger already tapping beside it or where its cross comes does
//     not close it unread: both wait as its answers do, and Esc, which is no stray tap, closes it at once;
//   - a file that never went up is told after a reload as one that did, and its marker is not sent as words; a
//     file attached again keeps its place in the message when the chat is left and come back to;
//   - a review says "Saved" only of what the other computer kept, and a mark taken off that still stands there
//     could not be saved, whatever became of a note;
//   - the map says a session closed or opened when it did, not when its computer stopped answering or came back,
//     and its ghost ship stands at a project that is on it, under that project's name.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<chat|hold|menu|assistant|tasks>-<width>-<covered|uncovered>.png), if anywhere. ONLY_W=390: one
// width. PART=sheets, PART=panels, PART=page, PART=said: one part.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, serveDir, sleep, bypassWorker } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3], PART = process.env.PART || '';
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
    ['export async function attach(project, session, file) {', "if (window.__top) return window.__top.attach();"],
    ["export async function getGrid(project, sub = '', { fresh = false } = {}) {", 'if (window.__top?.grids) return { project, sub: null, counts: {}, cards: window.__top.grids[project] || [], free_worktrees: [] };'],
    ['export async function postShotsVerdict(body) {', 'if (window.__top?.older) return window.__top.older(body);'],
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
// An item on the Requests page whose options are buttons, each of one height.
const item = (id, text = 'Turn off the old v1 API routes this Friday, or wait a month?') => ({ id, project: 'acme-api', session: 'master', source: 'question', state: 'question', text, options: [{ key: 'a', text: 'this Friday' }, { key: 'b', text: 'in a month' }], recommended: 'a', since_ago: 600, at_ago: 600, explain_demo: Array(6).fill('Two toolbox scripts still call them, and stop working until they are moved.').join('\n\n') });
const CHAT = '/p/acme-api/s/api-fix', GHOST = '/ghosts/steady-heron', CARD = '.foryou-choices .btn';
// `on`: its answers, the first being the one pressed; `gives`: what that one sends.
const UNDER = {
  chat: { said: "a chat's permission request", route: CHAT, stub: { prompt: prompt(3) }, on: '.session [role=dialog] .ask .opt', gives: 'under=1' },
  list: { said: 'the list of permission requests', route: '/', stub: { asks: [{ project: 'acme-api', session: 'api-fix', since_ago: 480, prompt: prompt(3) }] }, open: '.asks-fold', on: '.asks-list .ask .opt', gives: 'under=1' },
  proposals: { said: "the assistant's proposals", route: '/', stub: { pending: [PROPOSAL] }, on: '.as-ask-btns button', gives: 'under=yes' },
  passkey: { said: 'a new passkey', route: '/', stub: { passkeys: [PASSKEY] }, on: '.notice-answers button', gives: 'under=mine' },
  offer: { said: 'a shared ghost', route: GHOST, stub: { offers: [OFFER] }, on: '.ghost-share > footer button', last: true, gives: 'under=accept' },
  hold: { said: "a ghost's held call", route: GHOST, stub: { holds: [HOLD] }, on: '.ghost-hold-answers button', gives: 'under=once' },
  ask: { said: "a ghost's question", route: GHOST, stub: { ghostAsks: [ASK] }, on: '.ghost-picks button', gives: 'under=Monday' },
  page: { said: 'a card on the Requests page', route: '/queue', stub: { waiting: [item('under')] }, on: CARD, gives: 'under=a' },
  secret: { said: 'a session that needs a secret, under a picture', route: CHAT, picture: true, stub: { keys: [{ ...SECRET, id: 'under' }] }, on: '.secret-decline', gives: 'under=decline' },
};

const install = () => {
  const real = window.fetch.bind(window), wait = (ms) => new Promise(r => setTimeout(r, ms));
  const S = window.__top = { prompt: null, waiting: null, asks: [], pending: [], passkeys: [], keys: [], offers: [], holds: [], ghostAsks: [], hold: {}, sent: [], presses: [], on: null, lost: 0 };
  try { Object.assign(S, JSON.parse(sessionStorage.getItem('top.stub') || '{}')); } catch {}
  // A second computer, paired and answering ('online') or silent ('offline'): api.js reads which at every read.
  if (S.paired) try { localStorage.setItem('gf.fixture.paired', S.paired); } catch {}
  // An upload the server took, or one that did not get there.
  S.attach = async () => { if (S.refuse) throw new Error('Failed to fetch'); return { ok: true, path: '/tmp/plan.png' }; };
  // A computer from before #509 (lib/shots.mjs cleanVerdict as it was): a note with no mark is dropped, the answer
  // says what it kept, and a state with nothing left in it is refused.
  if (S.older) S.older = async (body) => {
    S.sent.push(body);
    if (body.flow) return { ok: true, verdict: { flow: body.flow.v ? body.flow : null, chapters: body.chapters }, state: { label: 'NOT REVIEWED' } };
    const kept = Object.fromEntries(Object.entries(body.state).filter(([, x]) => x.v));
    if (Object.keys(body.state).length && !Object.keys(kept).length) throw Object.assign(new Error('no usable verdicts in that state'), { body: { ok: false, text: 'no usable verdicts in that state' } });
    return { ok: true, verdict: kept, state: { label: 'NOT REVIEWED' } };
  };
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
    return [...log('fleet_answer').map(a => `${a.expect}=${a.text}`), ...log('jarvis_confirm').map(a => `${a.id}=${a.answer}`),
      ...log('fleet_ledger').filter(a => a.verb === 'answer').map(a => `${a.id}=${a.option || a.text}`), ...S.sent]; };
  window.fetch = async (url, opts) => {
    const u = String(url), base = async () => (await real(url, opts)).json();
    while (S.still && /fixtures\//.test(u)) await wait(20);
    if (S.waiting && /fixtures\/waiting\.json/.test(u)) return json({ items: await read('waiting') });
    if (/fixtures\/asks\.json/.test(u)) return json({ ok: true, asks: S.asks });
    if (/fixtures\/jarvis\.json/.test(u)) return json({ ...await base(), pending: await read('pending') });
    if (/fixtures\/pane-acme-api-api-fix\.json/.test(u)) return json({ ...await base(), prompt: S.all().some(x => x.startsWith('under=')) ? null : S.prompt });
    if (/fixtures\/ghosts\.json/.test(u) && (S.holds.length || S.ghostAsks.length)) { const j = await base(), g = j.ghosts[0]; Object.assign(g, { status: 'ready', holds: S.holds, asks: S.ghostAsks }); g.card.status = 'ready'; return json(j); }
    return real(url, opts);
  };
  // A panel goes: from now, and what the first frame without it draws.
  S.goes = () => { S.goneAt = performance.now(); S.liveAt = 0; requestAnimationFrame(() => { S.first = S.buttons().map(S.live); }); };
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
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile: touch }));
    if (touch) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
    // NOT THROUGH THE APP'S SERVICE WORKER, which no row here is about. A worker that goes while a page is loading
    // takes one of its files with it, and that page stays blank: "the app never came", at whichever row was next.
    await bypassWorker(b);
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 200; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(40); } return null; };
    const settled = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // For what a row stands on: a cover that never opened would make its row pass, or fail, for nothing.
    //   The page's own words are said as well as the dialogs: "no dialog" is one answer for a page still blank,
    // a lock nobody pressed and an app with nothing open, and those are three different faults.
    const seen = () => b.evaluate(() => `${[...document.querySelectorAll('[role=dialog]')].map(n => n.getAttribute('aria-label')).join(' | ') || 'no dialog'}; the page ${location.search}${location.hash} (${document.readyState}) reads "${(document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120)}"`)
      .catch((e) => `the page did not answer (${e.message})`);
    const must = async (what, fn, ...a) => { const t0 = Date.now(), v = await until(fn, ...a); if (!v) throw new Error(`covered-wait-check: ${w}: ${what} never came in ${((Date.now() - t0) / 1000).toFixed(1)} s; on screen: ${await seen()}`); return v; };
    let page = 0;
    const load = async (stub, route) => {
      if (!page) { await b.call('Page.navigate', { url: `${srv.base}/?0` }); await until(() => document.readyState === 'complete'); }
      await b.evaluate((s) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); sessionStorage.setItem('top.stub', s); return true; }, JSON.stringify(stub));
      page++;
      await b.call('Page.navigate', { url: `${srv.base}/?${page}#${route}` });
      await must("the lock's button", (n, l) => { if (location.search !== `?${n}`) return false; const x = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); x?.click(); return !!x; }, page, en['lock.bypass']);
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
    const save = () => { const n = document.querySelector('#fleet-secret-value'); if (n) { n.value = 'v'; n.form.requestSubmit(); } return true; };

    // The request up and ready, with nothing over it: then covered, by a secret's sheet unless it says else.
    const uncovered = async (k, more = {}) => {
      await load({ ...k.stub, ...more, on: k.on, hold: { keys: true, ...more.hold } }, k.route);
      if (k.open) { await must('the line that opens it', (s) => !!document.querySelector(s), k.open); await b.evaluate((s) => { document.querySelector(s).click(); return true; }, k.open); }
      if (!k.picture) { if (!await ready()) throw new Error(`covered-wait-check: ${w}: ${k.said} never came up ready`); await settled(); }
    };
    const cover = async (secret = SECRET) => { await b.evaluate((x) => { __top.keys = [x]; __top.hold = {}; return true; }, secret); await secretUp(); };
    // A picture of the owner's own, attached and opened: the one thing drawn over a secret's sheet everywhere.
    const attached = async () => {
      await must('the box', () => !!document.querySelector('.composer textarea'));
      await b.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30);
        const d = new DataTransfer(); d.items.add(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'plan.png', { type: 'image/png' }));
        document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true;
      });
      await must('the attached picture', () => !!document.querySelector('.composer .att-view:not(.att-why)'));
    };
    const picture = async () => {
      await attached(); await b.evaluate(() => { document.querySelector('.composer .att-view').click(); return true; });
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
      for (let i = 0; i < TAPS; i++) { const t0 = Date.now(); if (during && i === 15) await b.evaluate(...[during].flat()); await tap(p); await sleep(Math.max(0, EVERY_MS - (Date.now() - t0))); }
      return b.evaluate((max) => { __top.drumming = false; const at = __top.presses; return at.length > 0 && at.every((t, i) => !i || t - at[i - 1] < max); }, PAUSED_MS);
    };
    const steady = async (go) => { for (let i = 0; i < 3; i++) { const r = await go(); if (r) return r; } return { answered: 'three runs, and the finger paused in each' }; };
    // The finger stops, the owner reads, and taps once.
    const deliberate = async (k) => { if (!await ready()) return `never ready: ${await b.evaluate(() => `${__top.buttons().length} answers, ${__top.buttons().filter(__top.live).length} ready`)}`; await settled(); const was = (await under()).length; await tap(await middle(k.on, k.last)); await sleep(350); return (await under()).slice(was); };
    const watch = () => b.evaluate(() => { Object.assign(__top, { watch: true, goneAt: 0, liveAt: 0, first: null, lost: 0 }); return true; });
    // Ready so long after the cover went; the first frame without it.
    const waited = async () => { const ms = await until(() => (__top.goneAt && __top.liveAt > __top.goneAt ? Math.round(__top.liveAt - __top.goneAt) : 0)); return ms >= 1450 && ms < 2600 ? 'yes' : `no: ${ms} ms`; };

    if (PART !== 'sheets') {
      // ── under a panel ──────────────────────────────────────────────────────────────────────────
      const chat = UNDER.chat, hold = UNDER.hold, size = (x, y) => b.call('Emulation.setDeviceMetricsOverride', { width: x, height: y, deviceScaleFactor: 2, mobile: touch });
      const there = (sel) => b.evaluate((q) => !!document.querySelector(q), sel), focused = () => b.evaluate(() => { const n = document.activeElement; return n?.matches('.modal') ? 'the sheet' : n?.matches('input, textarea') ? n.value : n?.tagName; });
      // Closed from the page, past the filter that holds the finger up: that click is no finger.
      const closes = (sel) => [(s) => { const d = __top.drumming; __top.drumming = false; __top.goes(); document.querySelector(s)?.click(); __top.drumming = d; return true; }, sel], does = (what) => b.evaluate(...what);
      const open = () => b.evaluate(() => [...document.querySelectorAll('.scrim:not([data-leaving]) h2')].map(n => n.textContent)), CHAT_ASKS = en['sess.asksPermission'];
      const PANELS = {
        menu: { said: 'the menu', at: '.side.open', by: ['.menu-btn'], shut: '.side-scrim' },
        assistant: { said: "the assistant's panel", at: '.assistant', by: ['.menu-btn', '.as-entry'], shut: '.as-head .x' },
        tasks: { said: 'the list of tasks', at: '.rail', by: ['.menu-btn', '.tk-entry'], shut: '.rail-head .x' },
      };
      const show = async (p) => { for (const q of w <= 900 ? p.by : p.by.slice(-1)) { await tap(await middle(q)); await settled(); } await must(p.said, (q) => !!document.querySelector(q), p.at); await settled(); };
      const quiet = async (more = {}) => { await load({ on: chat.on, ...more }, CHAT); await must('the chat', () => !!document.querySelector('.composer textarea')); await settled(); };
      if (!PART || PART === 'page') {
        // ── the Requests page ────────────────────────────────────────────────────────────────────
        const P = `${w}, the Requests page`, A = item('under'), B = item('next'), all = async () => (await b.evaluate(() => __top.all())).filter(x => !x.startsWith('top='));
        const requests = async (items, more = {}) => { await load({ waiting: items, on: CARD, ...more }, '/queue'); if (!more.hold?.waiting) { await must('the cards', (q) => !!document.querySelector(q), CARD); await settled(); } };
        const between = async (from, least) => { const ms = await until((k) => (__top[k] && __top.liveAt > __top[k] ? Math.round(__top.liveAt - __top[k]) : 0), from); return ms >= least - 50 && ms < least + 1100 ? 'yes' : `no: ${ms} ms`; };
        const once = async () => { if (!await ready()) return 'never ready'; await settled(); const was = (await all()).length; await tap(await middle(await b.evaluate(() => __top.on))); await sleep(400); return (await all()).slice(was); };
        // What the first frame that has them draws, by the time each row starts from.
        const drawn = () => until(() => __top.first && [__top.first.length > 0, __top.first.some(Boolean)]);
        const from = (more = {}) => b.evaluate((x) => { Object.assign(__top, { cameAt: 0, liveAt: 0, goneAt: 0, first: null, lost: 0 }, x); const f = () => (__top.cameAt ? (__top.first = __top.buttons().map(__top.live)) : requestAnimationFrame(f)); f(); return true; }, more);

        if (touch) {
          await requests([A], { hold: { waiting: true } }); await must('the page', () => !!document.querySelector('.main h1')); await from({ hold: {} });
          is(`${P}, a card that comes up: the first frame draws its options waiting, and they wait 0.7 s`, [[true, false], 'yes'], [await drawn(), await between('cameAt', 700)]);
          await requests([A, B]); await ready(); await settled(); const spot = await middle(CARD);
          const r = await steady(async () => {
            await requests([A, B], { hold: { waiting: true } }); if (!await drum(spot, () => { __top.hold = {}; return true; })) return null;
            const early = await all(); if (early.length) return { early };
            // The first tap is meant, and the finger goes on.
            if (!await ready()) return { early: 'never ready' }; await settled(); if (!await drum(await middle(CARD))) return null;
            const answered = await all(); return { early, answered, next: await once() };
          });
          is(`${P}, a card that comes up under a finger already tapping: 45 taps answer nothing`, [], r.early ?? r.answered);
          is(`${P}, a card answered by a finger that taps on: the one that takes its place is not, and one tap after a pause answers it, once`, [['under=a'], ['next=a']], [r.answered, r.next]);
          await requests([A, B]); await ready(); await settled(); await b.evaluate((q) => { __top.goes(); __top.lost = 0; document.querySelector(q).click(); return true; }, CARD);
          const up = [await drawn(), await waited()];
          await requests([A]); await ready(); await settled(); await from({ waiting: [B] }); await b.evaluate((q) => { document.querySelector(q).click(); return true; }, CARD);
          is(`${P}, a card that comes into the place of the one just answered: it waits 1.5 s, and one tap answers it, once`, ['yes', ['next=a']], [await between('cameAt', 1500), await once()]);
          if (shots) { await requests([A, B]); await ready(); await settled(); await shot(`page-${w}-ready`); await b.evaluate((q) => { document.querySelector(q).click(); __top.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; }, CARD); await sleep(400); await settled(); await shot(`page-${w}-waiting`); }
          await requests([A]); await ready(); await settled(); await from({ waiting: [B, A] }); await must('the card above', () => __top.cameAt);
          is(`${P}, a card that moves up as the one before it is answered: the first frame draws it waiting, and it waits 1.5 s; and one that another comes above waits 1.5 s, and one tap answers one of them, once`,
            [[[true, false], 'yes'], ['yes', ['next=a']]], [up, [await between('cameAt', 1500), await once()]]);
        }
        {
          await requests(Array.from({ length: 12 }, (_, i) => item(i === 11 ? 'under' : `more-${i}`))); await ready(); await settled(); await b.evaluate(() => { __top.lost = 0; return true; });
          await b.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w / 2, y: 500, deltaX: 0, deltaY: 6000 }); await sleep(600);
          const [far, lost, at] = await b.evaluate((q) => { const r = [...document.querySelectorAll(q)].at(-2).getBoundingClientRect(); return [document.querySelector('.main').scrollTop > 100, __top.lost, { x: r.x + r.width / 2, y: r.y + r.height / 2 }]; }, CARD);
          await tap(at); await sleep(400); is(`${P}, scrolled by hand: nothing waits for that, and a tap answers at once`, [true, 0, ['under=a']], [far, lost, await all()]);
        }
        // The Explain sheet: opened by the person's own press, with the answers to another question in it.
        if (touch) {
          const ASKED = '.explain-options .btn', explain = () => b.evaluate(() => { __top.on = '.explain-options .btn'; document.querySelector('.foryou-actions .btn').click(); return true; });
          await requests([A]); await ready(); await from({ on: ASKED }); await explain();
          is(`${P}, Explain: the first frame draws its sheet's options waiting, and they wait 0.7 s`, [[true, false], 'yes'], [await drawn(), await between('cameAt', 700)]);
          await requests([A]); await ready(); await explain(); await ready(); await b.evaluate(() => { const o = new MutationObserver(() => { if (document.querySelector('.explain-text')) { o.disconnect(); __top.goes(); } }); o.observe(document, { childList: true, subtree: true }); return true; });
          is(`${P}, Explain: the explanation arrives over the options, the first frame with it draws them waiting, and they wait 1.5 s`, [[true, false], 'yes'], [await drawn(), await waited()]);
          await requests([A]); await ready(); await explain(); await ready(); await settled(); const option = await middle(ASKED);
          const x = await steady(async () => {
            // From when the option's place is the sheet's: on a phone it slides up, and a tap before that is on the
            // dark, which closes it. An answer closes it too, and is said as one, not as a finger with nothing under it.
            await requests([A]); await ready(); await explain(); await until((p) => !!document.elementFromPoint(p.x, p.y)?.closest('.modal'), option);
            for (let i = 0; i < 4 && !(i && await there('.explain-text')); i++) if (!await drum(option)) { const early = await all(); return early.length ? { answered: early, one: 'answered by then' } : null; }
            return { answered: await all(), one: await there('.explain-text') ? await once() : 'no explanation' };
          });
          is(`${P}, Explain: 45 taps where an option stands, from when the sheet is there and as the explanation arrives, answer nothing, and one after a pause answers, once`, [[], ['under=a']], [x.answered, x.one]);
        }
        // The Reply window's Send, with something to send.
        const SEND = '.modal footer .btn', reply = async (words) => { await b.evaluate(() => { [...document.querySelectorAll('.foryou-actions .btn')].at(-1).click(); return true; }); await must('the box', () => !!document.querySelector('.modal textarea'));
          if (words) await b.evaluate((v) => { const n = document.querySelector('.modal textarea'); n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); return true; }, words); };
        await requests([A]); await reply('yes'); await b.evaluate(() => { document.querySelector('.modal .x').click(); return true; }); await until(() => !document.querySelector('.modal')); await from({ on: SEND }); await reply();
        is(`${P}, Reply with words kept from before: Send is live in the first frame, and one tap sends them, once`, [[true, true], ['under=yes']], [await drawn(), await once()]);
        if (touch) {
          const y = await steady(async () => {
            await requests([A], { hold: { keys: true } }); await reply('yes'); await b.evaluate((q) => { __top.on = q; return true; }, SEND); await settled(); const at = await middle(SEND);
            await cover(); return await drum(at, save) ? { answered: await all(), one: await once() } : null;
          });
          is(`${P}, Reply under a request for a secret: 45 taps where Send stands, while that goes, send nothing, and one after a pause sends, once`, [[], ['under=yes']], [y.answered, y.one]);
        }

        // ── a letter, with something over the chat ────────────────────────────────────────────────
        const wrote = () => b.evaluate(() => { const n = document.querySelector('.session .composer textarea'); return [n ? n.value : 'the chat was left', !!n && document.activeElement === n, location.hash]; }), blur = () => b.evaluate(() => { document.activeElement?.blur(); return true; });
        const went = [];
        for (const p of Object.values(PANELS).slice(w <= 900 ? 0 : 1)) {
          await quiet(); const at = (await wrote())[2]; await show(p); await blur();
          for (const k of ['h', 'Enter', 'Q', 'Space']) { await key(k); await blur(); } const over = await wrote();
          if (w <= 900) {
            await does(closes(p.shut)); await settled(); await blur(); await key('h'); await key('i');
            went.push([p.said, [['', false, at], ['hi', true, at]], [over, await wrote()]]);
          } else is(`${w}, a letter, Q and Space beside ${p.said}, a column: they go into the message`, ['hQ ', false, at], over);
        }
        // One row for the three, each by its name: that a panel lies over what is under it is asked of each in the part before.
        if (went.length) is(`${w}, a letter, Enter, Q and Space with the menu, the assistant's panel or the list of tasks over a chat go nowhere, and a letter goes into the message once it goes`, went.map(([said, want]) => [said, want]), went.map(([said, , got]) => [said, got]));

        // ── a review's keys, however it was opened ───────────────────────────────────────────────
        const REVIEW = '/reviews/-/work/2026-03-05_14-02-11', stands = () => must('the review', () => !!document.querySelector('.review-verdict .btn')).then(settled);
        const WAYS = {
          'from the list': async () => { await load({}, '/reviews'); await must('the reviews', () => !!document.querySelector('.extra-card')); await b.evaluate((r) => { location.hash = `#${r}`; return true; }, REVIEW); },
          'by its address': () => load({}, REVIEW),
          'and loaded again': async () => { await load({}, REVIEW); await stands(); await b.evaluate(() => { window.__old = true; return true; }); await b.call('Page.reload'); await until((l) => { if (window.__old) return false; const n = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); n?.click(); return !!n; }, en['lock.bypass']); },
        };
        for (const [how, go] of Object.entries(WAYS)) {
          await go(); await stands(); await sleep(200); const said = [];
          for (const k of ['a', 'r']) { await key(k); await sleep(150); said.push(await b.evaluate(() => [...document.querySelectorAll('.review-verdict .btn')].map(n => n.getAttribute('aria-pressed')).join())); }
          await key('q'); await sleep(300); is(`${w}, a review opened ${how}: a approves it, r rejects it, and q goes back`, ['true,false', 'false,true', '#/reviews'], [...said, await b.evaluate(() => location.hash)]);
        }
        await load({}, '/search'); await must('the search', () => document.activeElement?.matches('.main input')); await blur(); await key('/'); const found = await b.evaluate(() => !!document.activeElement?.matches('.main input')); await blur(); await key('q'); await sleep(300);
        is(`${w}, Search: / goes to its box, and q goes back`, [true, false], [found, await b.evaluate(() => location.hash.startsWith('#/search'))]);

        // ── a note with no mark ──────────────────────────────────────────────────────────────────
        // Its first step has a mark already, and is left alone.
        const STILLS = '/reviews/-/work/2026-03-05_09-30-00';
        if (touch) for (const [what, run, n, NOTES] of [['a run of stills', STILLS, 1, '.review-step:nth-of-type(n+2) textarea'], ['a recording', REVIEW, 2, '.review-verdict textarea, .review-step textarea']]) {
          const notes = () => b.evaluate((q) => [...document.querySelectorAll(q)].map(x => x.value), NOTES);
          await load({}, run); await must('the notes', (q) => !!document.querySelector(q), NOTES);
          await b.evaluate((q, k) => { [...document.querySelectorAll(q)].slice(0, k).forEach((x, i) => { x.value = `note ${i + 1}`; x.dispatchEvent(new Event('input', { bubbles: true })); }); return true; }, NOTES, n);
          const said = await until((l) => [...document.querySelectorAll('.main p[role=status]')].some(x => x.textContent === l), en['phone.saved']), stop = await b.evaluate((q) => document.querySelector(q).maxLength, NOTES);
          await b.evaluate(() => { location.hash = '#/reviews'; return true; }); await must('the reviews', () => !!document.querySelector('.extra-card')); await b.evaluate((r) => { location.hash = `#${r}`; return true; }, run); await must('the notes', (q) => !!document.querySelector(q), NOTES); await sleep(200);
          is(`${w}, a note on ${what} with no mark: "Saved", there at the next visit, and still not reviewed; its box stops where the server does`, [true, Array.from({ length: n }, (_, i) => `note ${i + 1}`), en['phone.unreviewed'], 2000],
            [said, (await notes()).filter(Boolean), await b.evaluate(() => document.querySelector('.main .pill.says').textContent), stop]);
        }
      }
      if (PART === 'page') { is(`${w}: no page error`, [], errors); await b.close(); b = null; continue; }
      if (!PART || PART === 'said') {
        // ── a sheet that opens by itself, under a finger already tapping ─────────────────────────
        const NOTICE = en['notice.title'], CROSS = '[role=dialog]:has(.enrol-notice) > header .x', KEY = [{ ...PASSKEY, id: 'top' }];
        const arriving = async () => { await load({ passkeys: KEY, hold: { passkeys: true }, on: CROSS }, '/'); await sleep(300); await settled(); };
        const lands = async () => { await b.evaluate(() => { __top.hold = {}; return true; }); await must('the notice', () => !!document.querySelector('.enrol-notice')); await settled(); };
        const crossReady = () => until((q) => { const n = document.querySelector(q); return !!n && __top.live(n); }, CROSS);
        const beside = touch ? { x: w / 2, y: 60 } : { x: 60, y: h - 60 };
        await arriving(); await lands(); const cross = await middle(CROSS); if (shots) await shot(`said-notice-${w}-waiting`);
        // Where the sheet's facts come: on a phone it slides up from the foot, and for that long a tap there is beside it.
        const facts = await middle('.enrol-notice .notice-facts');
        for (const [where, p] of [['where it comes to stand', facts], ['beside it', beside], ['where its cross comes', cross]]) {
          const r = await steady(async () => { await arriving(); return await drum(p, () => { __top.hold = {}; return true; }) ? { left: [await open(), await b.evaluate(() => __top.all())] } : null; });
          is(`${w}, a new passkey's notice that comes up under a finger tapping ${where}: 45 taps neither close nor answer it`, [[NOTICE], []], r.left ?? r.answered);
        }
        for (const [where, p] of [['beside it', beside], ['on its cross', cross]]) {
          await arriving(); await lands(); const live = !!await crossReady(); await tap(p); await sleep(400);
          is(`${w}, ...and one tap ${where} after a pause closes it, and answers nothing`, [true, [], []], [live, await open(), await b.evaluate(() => __top.all())]);
        }
        await arriving(); await b.evaluate((q) => { const f = () => { const n = document.querySelector(q); if (n) __top.first = __top.live(n); else requestAnimationFrame(f); }; f(); return true; }, CROSS); await b.evaluate(() => { __top.hold = {}; return true; });
        await must('the notice', () => __top.first != null); const drawnLive = await b.evaluate(() => __top.first); await key('Escape'); await sleep(300);
        is(`${w}, ...its cross is drawn waiting in the first frame, and Esc closes it at once`, [false, []], [drawnLive, await open()]);
        await arriving(); await lands(); await until(() => [...document.querySelectorAll('.notice-answers button')].every(__top.live)); await tap(await middle('.notice-answers button')); await must('the answer', (l) => [...document.querySelectorAll('.enrol-notice footer .btn')].some(n => n.textContent === l), en['common.close']);
        await settled(); await tap(await middle(CROSS)); await sleep(400); is(`${w}, ...and once it is answered its cross closes it at the first tap`, [['top=mine'], []], [await b.evaluate(() => __top.all()), await open()]);

        // ── a draft whose files a reload dropped ─────────────────────────────────────────────────
        const BOX = '.session .composer textarea', words = () => b.evaluate((q) => document.querySelector(q)?.value, BOX);
        const note = () => b.evaluate(() => (document.querySelector('.composer .att-lost')?.textContent || '').replace(/\s+/g, ' ').trim());
        const write = (text, at) => b.evaluate((q, v, i) => { const n = document.querySelector(q); n.focus(); n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); n.setSelectionRange(i, i); return true; }, BOX, text, at);
        const paste = (state) => b.evaluate(async (q) => { const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30); const d = new DataTransfer(); d.items.add(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'plan.png', { type: 'image/png' }));
          document.querySelector(q).dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; }, BOX).then(() => must(`a file that reads ${state}`, (x) => !!document.querySelector(`.composer .att-${x}`), state));
        const again = async (stub = {}) => {
          await b.evaluate((s) => { window.__old = true; sessionStorage.setItem('top.stub', s); return true; }, JSON.stringify({ on: chat.on, ...stub })); await b.call('Page.reload');
          await until((l) => { if (window.__old) return false; const n = [...document.querySelectorAll('.auth-card button')].find(e => e.textContent.includes(l)); n?.click(); return !!n; }, en['lock.bypass']);
          await must('the box', (q) => !!document.querySelector(q), BOX); await settled();
        };
        const away = async () => { await b.evaluate(() => { location.hash = '#/queue'; return true; }); await must('another page', () => !document.querySelector('.session')); await b.evaluate((r) => { location.hash = `#${r}`; return true; }, CHAT); await must('the box', (q) => !!document.querySelector(q), BOX); await settled(); };
        const sends = async () => { await b.evaluate(() => { document.querySelector('.composer button[type=submit]').click(); return true; }); await sleep(500); return b.evaluate(() => (window.__fixtureAudit?.() || []).filter(r => r.tool === 'fleet_send').map(r => r.args.prompt)); };
        const LOST = `${en['sess.filesLost.one']} ${en['common.ok']}`;
        await quiet({ refuse: true }); await write('look at this', 12); await paste('err'); const had = await words(); await again();
        if (shots) await shot(`said-draft-${w}-lost`);
        is(`${w}, a message whose only file did not go up, after a reload: the lost file is told, and its marker is no longer in the box nor in what is sent`,
          ['look at this [Image 1] ', 'look at this', LOST, ['look at this']], [had, await words(), await note(), await sends()]);
        await quiet(); await write('look at this now', 12); await paste('ok'); await again(); await write(await words(), 12); await paste('ok');
        const put = await words(); if (shots) await shot(`said-draft-${w}-again`); await away();
        is(`${w}, a file attached again with the lost one still told, the chat left and come back to: its marker stays where it was put, and the file goes there`,
          ['look at this [Image 1] now', 'look at this [Image 1] now', LOST, ['look at this [Image 1: /tmp/plan.png] now']], [put, await words(), await note(), await sends()]);

        // ── a review on a computer that did not keep the note ────────────────────────────────────
        const status = () => b.evaluate(() => [...document.querySelectorAll('.main p[role=status]')].map(x => x.textContent).join(' '));
        const KEPT = en['phone.saved'], NOT = en['phone.noteNotKept'], WHY = en['phone.noteNeedsMark'];
        const toasts = () => b.evaluate(() => [...document.querySelectorAll('.toast')].map(n => n.textContent.trim()).join(' | '));
        const under = (q) => b.evaluate((x) => document.getElementById(document.querySelector(x)?.getAttribute('aria-describedby'))?.textContent || '', q);
        const says = () => until((l) => { const s = [...document.querySelectorAll('.main p[role=status]')].map(x => x.textContent).join(' '); return s && s !== l ? s : null; }, en['phone.saving']);
        // The stills have one step marked, so what goes has something to keep; with that mark taken back it has nothing, and is refused.
        // The note alone goes on a step that never had a mark.
        const RECORDED = '/reviews/vm/work/2026-03-05_13-20-00', STILLS = '/reviews/-/work/2026-03-05_09-30-00', FIRST = '.review-step:nth-of-type(1)', SECOND = '.review-step:nth-of-type(2)';
        const press = (q) => b.evaluate((x) => { document.querySelector(x).click(); return true; }, q);
        const jot = (q, v) => b.evaluate((x, text) => { const n = document.querySelector(x); n.focus(); n.value = text; n.dispatchEvent(new Event('input', { bubbles: true })); return true; }, q, v);
        for (const [what, run, NOTE, MARK, bare] of [['a recording', RECORDED, '.review-verdict textarea', '.review-verdict .btn'], ['a run of stills', STILLS, `${SECOND} textarea`, `${SECOND} .row .btn`], ['a run of stills with no step marked', STILLS, `${SECOND} textarea`, `${SECOND} .row .btn`, true]]) {
          await load({ paired: 'online', older: true }, run); await must('the review', (q) => !!document.querySelector(q), NOTE); await settled();
          if (bare) { await press(`${FIRST} .row .btn`); await says(); }
          await b.evaluate((q) => { const x = document.querySelector(q); x.focus(); x.value = 'the menu is cut'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; }, NOTE); const first = await says();
          const alert = await b.evaluate(() => document.querySelector('.main p.err[role=alert]')?.textContent || ''), kept = await b.evaluate((q) => document.querySelector(q).value, NOTE), line = await under(NOTE);
          if (shots) await shot(`said-review-${w}-${bare ? 'bare' : run === STILLS ? 'stills' : 'recording'}`);
          await b.evaluate((q) => { document.querySelector(q).click(); return true; }, MARK); await until((l) => [...document.querySelectorAll('.main p[role=status]')].some(x => x.textContent === l), KEPT);
          is(`${w}, a note with no mark on ${what} of a computer that drops it: it says so and not "Saved", why is under the box, the words stay in it, and with a mark it is saved`,
            [NOT, WHY, '', 'the menu is cut', KEPT, ''], [first, line, alert, kept, await status(), await under(NOTE)]);
        }
        await load({ paired: 'online', older: true }, RECORDED); await must('the review', (q) => !!document.querySelector(q), '.review-verdict textarea');
        await b.evaluate((q) => { const x = document.querySelector(q); x.focus(); x.value = 'the menu is cut'; x.dispatchEvent(new Event('input', { bubbles: true })); location.hash = '#/queue'; return true; }, '.review-verdict textarea');
        await must('another page', () => !document.querySelector('.review-verdict')); await sleep(600);
        is(`${w}, ...and with the page left before the answer, the next page says it was not kept`, [1, NOT], [await b.evaluate(() => __top.sent.length), await toasts()]);
        // THE SAME REFUSAL WITH AN OK STILL STANDING THERE. It wrote nothing, so that computer has the OK it kept last,
        // and one of those can let a worker call itself done: it is a mark that could not be saved, not a note.
        const FAILED = en['phone.saveFailed'], REFUSED = 'no usable verdicts in that state', OK = `${FIRST} .row .btn`;
        const after = async (was) => { await until((x, l) => { const s = document.querySelector('.main p[role=status]')?.textContent; return s && s !== x && s !== l; }, was, en['phone.saving']); return [await status(), await b.evaluate((l) => [...document.querySelectorAll('.main .btn')].some(n => n.textContent.trim() === l), en['phone.retry']), await b.evaluate(() => document.querySelector('.main p.err[role=alert]')?.textContent || '')]; };
        await load({ older: true }, STILLS); await must('the review', (q) => !!document.querySelector(q), OK); await jot(`${FIRST} textarea`, 'the menu is cut'); const noted = await says();
        await press(OK); const off = [...await after(KEPT), await under(`${FIRST} textarea`)]; if (shots) await shot(`said-review-${w}-standing`); await press(OK); const on = await after(FAILED);
        is(`${w}, an OK with a note that is taken off, on a computer that refuses it and still has the OK: it could not be saved, with Try again, and nothing is said of the note; put back, it is saved`,
          [KEPT, [FAILED, true, REFUSED, ''], [KEPT, false, '']], [noted, off, on]);
        await load({ older: true }, STILLS); await must('the review', (q) => !!document.querySelector(q), OK); await jot(`${SECOND} textarea`, 'the menu is cut'); const alone = await says();
        await press(OK); is(`${w}, ...and an OK with no note, taken off with a note alone on another step: the same, and that note still says it needs a mark`, [NOT, [FAILED, true, REFUSED, WHY]], [alone, [...await after(NOT), await under(`${SECOND} textarea`)]]);
        await b.evaluate(() => { location.hash = '#/queue'; return true; }); await must('another page', () => !document.querySelector('.review-step')); await sleep(600);
        is(`${w}, ...and with the page left like that, the next page says it could not be saved`, FAILED, await toasts());

        // ── the map, and a computer that stops answering ─────────────────────────────────────────
        const card = (name, age, more = {}) => ({ name, status: 'working', age, ...more });
        const GRIDS = { 'acme-api': [card('api-fix', 600), card('docs-pass', 900)], toolbox: [card('playground', 300)], 'acme-api@vm': [card('import', 5), card('types', 60)] };
        const map = async (stub) => { await load({ grids: GRIDS, ...stub }, '/map'); await must('the map', () => !!document.querySelector('.island')); await must('the ghost ship', () => !!document.querySelector('.ghostship')); await settled(); };
        const ticks = () => b.evaluate(() => [...document.querySelectorAll('.ticker .tick span')].map(n => n.textContent));
        const now = async (stub, there) => { await b.evaluate((x) => { if (x.paired) localStorage.setItem('gf.fixture.paired', x.paired); Object.assign(__top, x); return true; }, stub); await must(`the map with ${there.join(', ') || 'nothing'}`, (want) => [...document.querySelectorAll('.island')].map(n => n.dataset.island).join() === want, there.join()); await settled(); await sleep(150); };
        // What the ship says and where it stands: the panel whose top its foot is at, under the middle of it.
        const ship = async () => { await sleep(200); await settled(); return b.evaluate(() => { const s = document.querySelector('.ghostship'); if (!s) return null; const m = new DOMMatrix(getComputedStyle(s).transform), o = document.querySelector('.ocean').getBoundingClientRect(), r = s.getBoundingClientRect(), x = r.left + r.width / 2, y = o.top + m.f + 64;
          const over = [...document.querySelectorAll('.island')].find(n => { const i = n.getBoundingClientRect(); return x >= i.left && x <= i.right && Math.abs(i.top - y) < 3; });
          return [s.querySelector('.ghost-tag')?.textContent, over?.dataset.island || 'nothing']; }); };
        const ALL = ['acme-api', 'toolbox', 'acme-api@vm'], HERE = ['acme-api', 'toolbox'];
        await map({ paired: 'online' }); await now({}, ALL); const at0 = await ship();
        await now({ paired: 'offline' }, HERE); const gone = await ticks(), at1 = await ship(); if (shots) await shot(`said-map-${w}-silent`);
        await now({ paired: 'online' }, ALL); const back = await ticks(), at2 = await ship();
        is(`${w}, the map as a paired computer stops answering and answers again: none of its sessions is told as closed, nor as opened`, [[], []], [gone, back]);
        is(`${w}, ...and the ghost ship, which was there, goes to a project that is on the map, by its name, and stays`, [['acme-api@vm · import', 'acme-api@vm'], ['toolbox · playground', 'toolbox'], ['toolbox · playground', 'toolbox']], [at0, at1, at2]);
        await map({ paired: 'online' }); await now({}, ALL); await now({ grids: { ...GRIDS, 'acme-api': [card('docs-pass', 900)] } }, ALL); await must('a line', () => document.querySelector('.tick'));
        is(`${w}, the map, a session that closes on a computer that answers: it is told, once, and the ship goes to its project`, [['acme-api: api-fix closed'], ['acme-api', 'acme-api']], [await ticks(), await ship()]);
        await map({}); const last = await ship(); await now({ grids: { 'acme-api': GRIDS['acme-api'] } }, ['acme-api']); const moved = [await ticks(), await ship()]; if (shots) await shot(`said-map-${w}-closed`);
        is(`${w}, the map as a project's last session closes: it is told, and the ghost ship stands at a project that is on the map, by its name`, [['toolbox · playground', 'toolbox'], [['toolbox: playground closed'], ['acme-api · api-fix', 'acme-api']]], [last, moved]);
        await b.evaluate(() => { document.querySelector('.tick').click(); return true; }); await sleep(200); const pressed = await ship();
        await now({ grids: {} }, []);
        is(`${w}, ...a press on that line moves it nowhere, and with nothing left on the map there is no ship`, [['acme-api · api-fix', 'acme-api'], null], [pressed, await ship()]);
      }
      if (PART === 'said') { is(`${w}: no page error`, [], errors); await b.close(); b = null; continue; }
      const comes = async (n = 3) => { await b.evaluate((x) => { __top.prompt = x; return true; }, prompt(n)); await must("the chat's request", () => !!document.querySelector('.session [role=dialog] .ask .opt')); if (!await ready()) throw new Error(`covered-wait-check: ${w}: the chat's request never came up ready`); await settled(); };
      // The chat's request comes up under the panel; a held call is there, and the panel is opened over it.
      // READY UNDER THE PANEL, before anything is pressed. A phone's panels are opened from the menu, and the menu
      // starts a wait as it goes: pressed inside it, a card took nothing under a panel that covered nothing either.
      const readyUnder = async (k, p) => { if (!await ready()) throw new Error(`covered-wait-check: ${w}: ${k.said} never came up ready under ${p.said}`); await settled(); };
      const beneath = async (k, p) => {
        if (k === chat) { await load({ on: k.on }, CHAT); await must('the chat', () => !!document.querySelector('.composer textarea')); await settled(); await show(p); await comes(); }
        else { await load({ ...k.stub, on: k.on }, k.route); if (!await ready()) throw new Error(`covered-wait-check: ${w}: ${k.said} never came up ready`); await settled(); await show(p); }
        await readyUnder(k, p);
      };
      // A session's request for a secret, coming up under the panel.
      const late = async (k, p) => {
        await load({ ...k.stub, on: k.on, hold: { keys: true } }, k.route); await sleep(300); await settled(); await show(p);
        await b.evaluate(() => { __top.hold = {}; return true; }); await readyUnder(k, p);
      };
      const search = async () => { await b.evaluate(() => { document.querySelector('.side .search').focus(); return true; }); await key('Escape'); };
      const aKey = async () => { if (!await ready()) return 'never ready'; const was = (await under()).length; await key('1'); await sleep(300); return (await under()).slice(was); };

      if (w <= 900) for (const [name, p] of Object.entries(PANELS)) {
        // A ghost's held call is asked under the menu alone: under the other two it said what the chat's request says.
        for (const k of name === 'menu' ? [chat, hold] : [chat]) {
          const n = `${w}, ${k.said} under ${p.said}`;
          await beneath(k, p); if (shots && k === chat) await shot(`${name}-${w}-covered`);
          let numbers = [];
          if (k === chat) { for (const c of ['1', '2', '3']) await key(c); await sleep(200); numbers = await under(); }
          if (numbers.length) await beneath(k, p);
          await b.evaluate((q) => { document.querySelector(q)?.focus(); return true; }, k.on); await key('Enter'); await key('Space'); await sleep(300);
          if (k === chat) is(`${n}: the keys 1, 2 and 3 answer nothing, and nor do Enter and Space with the focus on its answer`, [[], []], [numbers, await under()]);
          else is(`${n}: Enter and Space with the focus on its answer answer nothing`, [], await under());
          const r = await steady(async () => {
            await beneath(k, p); const at = await middle(k.on, k === hold);
            // The menu's dark is tapped where the answer is under it, and goes with the first of the taps.
            if (name === 'menu') { at.x = k === hold ? 310 : 336; await tap(at); }
            if (!await drum(at, name === 'menu' ? null : closes(p.shut))) return null;
            return { gone: !await there(p.at), answered: await under(), one: await deliberate(k) };
          });
          is(`${n}: 45 taps where its answer stands, while it goes, answer nothing`, [true, []], [r.gone, r.answered]);
          is(`${n}: ...then one tap after a pause answers it, once`, [k.gives], r.one);
          await beneath(k, p); await does(closes(p.shut)); if (shots && k === chat) { await sleep(300); await shot(`${name}-${w}-uncovered`); }
          const first = await until(() => __top.first && { some: __top.first.some(Boolean) }).then(x => x?.some);
          is(`${n}: it goes, and the first frame already draws the answers waiting, and they wait 1.5 s`, [false, 'yes'], [first, await waited()]);
        }
      }
      if (w <= 900) {
        // The other sheets that open by themselves are asked by one: it alone also saw the focus given where it must not be.
        {
          const k = UNDER.secret, n = `${w}, ${k.said.split(',')[0]} under the assistant's panel`;
          await late(k, PANELS.assistant); const both = await open();
          await b.evaluate((q) => { document.querySelector(q)?.focus(); return true; }, k.on); await key('Enter'); await key('Escape'); await sleep(300);
          is(`${n}: Enter on its answer and Esc answer nothing, and it stays`, [[], both], [await under(), await open()]);
          if ((await under()).length) await late(k, PANELS.assistant);
          await does(closes('.as-head .x')); is(`${n}: the panel goes, it waits 1.5 s, and one tap answers it, once`, ['yes', [k.gives]], [await waited(), await deliberate(k)]);
        }
        // Never stuck, however the panel went. No swipe closes one. Each panel is asked once of a window that changes, and
        // a phone turned and a window made wider once at least.
        const turned = (x, y) => async () => { await b.evaluate(() => { __top.goes(); return true; }); await size(x, y); };
        const WAYS = [
          ['menu', 'by Esc in its search', search], ['menu', 'for the assistant, and that goes', async () => { await tap(await middle('.as-entry')); await settled(); await readyUnder(chat, PANELS.assistant); await does(closes('.as-head .x')); }],
          ['menu', 'as the phone is turned', turned(932, 430)],
          ['assistant', 'as the window is made wider', turned(1280, 800)], ['tasks', 'as the window is made wider', turned(1280, 800)],
        ];
        for (const [name, how, go] of WAYS) {
          await beneath(chat, PANELS[name]); await go(); for (let i = 0; i < 6; i++) await key('1');
          const n = `${w}, ${chat.said} under ${PANELS[name].said}, which goes ${how}`;
          is(`${n}: the key 1 at once answers nothing, and after a pause once`, [[], ['under=1']], [await under(), await aKey()]);
          await size(w, h);
        }
        await load({ on: chat.on }, CHAT); await must('the chat', () => !!document.querySelector('.composer textarea')); await settled(); await show(PANELS.assistant); await does(closes('.as-head .x'));
        await b.evaluate((x) => { __top.prompt = x; __top.cameAt = 0; __top.liveAt = 0; return true; }, chat.stub.prompt); await ready();
        const ms = await b.evaluate(() => Math.round(__top.liveAt - __top.cameAt));
        is(`${w}, a panel that goes with no request under it: the one that comes next waits 0.7 s`, 'yes', ms >= 650 && ms < 1300 ? 'yes' : `no: ${ms} ms`);
      } else {
        // A column lies over nothing: the request is on top of it, takes the focus and takes its answer.
        for (const p of [PANELS.assistant, PANELS.tasks]) {
          await beneath(chat, p); const has = await focused();
          is(`${w}, ${chat.said} beside ${p.said}: it takes the focus, and the key 1 answers it, once`, ['the sheet', ['under=1']], [has, await aKey()]);
          // It comes up beside a column that is there already: opening one moves the card, and what moved waits.
          await load({ on: hold.on }, hold.route); await sleep(300); await settled(); await show(p); await b.evaluate((x) => { __top.holds = [x]; return true; }, HOLD);
          is(`${w}, ${hold.said} beside ${p.said}: one tap answers it, once`, [hold.gives], await deliberate(hold));
        }
        await beneath(chat, PANELS.assistant); await b.evaluate(() => { __top.lost = 0; return true; }); await does(closes('.as-head .x')); await sleep(300);
        is(`${w}, a column that goes from beside a request that is ready: it starts no wait`, [false, 0], [await there('.assistant'), await b.evaluate(() => __top.lost)]);
        await beneath(chat, PANELS.assistant); await size(390, 844); await settled(); await key('1'); await sleep(200); const hid = await under(); await does(closes('.as-head .x'));
        is(`${w}, the window made narrow, and the assistant's column is over the request: the key 1 answers nothing, and once after it goes`, [[], ['under=1']], [hid, await aKey()]);
        await size(w, h);
      }

      // ── the focus ──────────────────────────────────────────────────────────────────────────────
      const typed = async (box, what) => {
        await tap(await middle(box)); await until((q) => document.activeElement?.matches(q), box); await key('a');
        await comes(); const came = await focused(); await key('b'); await key('1'); const with1 = await focused(), said = await under();
        await b.evaluate(() => { __top.prompt = null; return true; }); await must('the request gone', (q) => !document.querySelector(q), chat.on); await sleep(200); await key('c');
        is(`${w}, typing in ${what} as a request comes up under it: the focus stays, a 1 is a letter, and it stays as the request goes`, ['a', 'ab1', [], 'ab1c'], [came, with1, said, await focused()]);
      };
      if (w <= 900) {
        await quiet(); await show(PANELS.assistant); await typed('.as-controls form input', "the assistant's panel");
        await quiet(); await show(PANELS.menu); await typed('.side .search', "the menu's search");
        await beneath(chat, PANELS.assistant); await tap(await middle('.as-controls form input')); const was = await focused(); await does(closes('.as-head .x')); await sleep(300);
        is(`${w}, the panel goes with the box that had the focus: the request takes it`, ['', 'the sheet'], [was, await focused()]);
      }
      if (w <= 900) {
        // WHOM A SHEET THAT GOES GIVES THE FOCUS TO. The rows above cannot say: a chat's request gives it to its own
        // button, which the panel hides, so the focus stayed in the box whether or not the sheet asked where it was.
        const has = () => b.evaluate(() => { const n = document.activeElement; return n.matches('.as-head .x') ? "the panel's button" : n.matches('.as-controls input') ? "the panel's box" : n.matches('.composer textarea') ? "the chat's box" : n.tagName; });
        const gone = async () => { await b.evaluate(() => { __top.keys = []; return true; }); await must('the secret gone', () => !document.querySelector('.secret-decline')); await sleep(200); };
        await quiet({ keys: [SECRET], hold: { keys: true } }); await show(PANELS.assistant); await tap(await middle('.as-controls form input')); await cover();
        const typing = await has(); await b.evaluate(() => { document.querySelector('.as-head .x').focus(); return true; }); const moved = await has(); await gone();
        is(`${w}, a request for a secret that goes from under the assistant's panel leaves the focus where the person has put it since`, ["the panel's box", "the panel's button", "the panel's button"], [typing, moved, await has()]);
        await quiet({ keys: [SECRET], hold: { keys: true } }); await tap(await middle('.composer textarea')); const chatting = await has(); await cover();
        await b.evaluate(() => { document.querySelector('.as-entry').click(); return true; }); await must('the panel', () => !!document.querySelector('.assistant')); await settled(); await b.evaluate(() => { document.activeElement?.blur(); return true; }); await gone();
        is(`${w}, a request for a secret that goes from under the assistant's panel, with the focus nowhere: the chat's box, under the panel too, does not take it`, ["the chat's box", 'BODY'], [chatting, await has()]);
      }
      await quiet({ keys: [SECRET] }); await secretUp(); await typed('#fleet-secret-value', "a secret's box");
      await quiet(); await comes(); is(`${w}, a request that comes up with nothing over it takes the focus`, 'the sheet', await focused());
      if (w <= 900) {
        // In a panel that floats: a sheet under the panel is not over what stands in it.
        await load({ keys: [SECRET], pending: [PROPOSAL], hold: { pending: true }, on: '.as-ask-btns button' }, CHAT); await secretUp();
        await b.evaluate(() => { document.querySelector('.as-entry').click(); return true; }); await must('the panel', () => !!document.querySelector('.assistant')); await b.evaluate(() => { __top.hold = {}; return true; }); await ready(); await settled();
        await tap(await middle('.assistant [role=dialog] > header .x')); await until(() => !document.querySelector('.assistant [role=dialog]')); await sleep(300);
        is(`${w}, a proposal in the assistant's panel is put away, with a secret's sheet under the panel: the focus goes back to its button`, true, await b.evaluate(() => !!document.activeElement?.matches('.assistant .proposal-return')));
      }

      // ── the other keys that say yes from anywhere ──────────────────────────────────────────────
      const stops = () => b.evaluate(() => (window.__fixtureAudit?.() || []).filter(r => r.tool === 'fleet_stop').length);
      const STOP = '.modal footer .btn.danger';
      const stopAsked = async (at = settled) => {
        await load({ keys: [SECRET], hold: { keys: true }, on: STOP }, '/p/acme-api/s/docs-pass'); await must('More', () => !!document.querySelector('.more-btn')); await settled();
        await tap(await middle('.more-btn')); await must('the menu', (x) => [...document.querySelectorAll('.menu button')].some(n => n.textContent.trim() === x), en['sess.stopMenu']);
        // What the first frame with the question draws, and when the press that opened it was.
        const drawn = await b.evaluate(async (x, on) => { __top.openedAt = performance.now(); [...document.querySelectorAll('.menu button')].find(n => n.textContent.trim() === x).click(); for (let i = 0; i < 60 && !document.querySelector(on); i++) await new Promise(requestAnimationFrame); return !!document.querySelector(on) && __top.live(document.querySelector(on)); }, en['sess.stopMenu'], STOP);
        await must('the question', (x) => document.querySelector('.scrim h2')?.textContent === x, en['sess.stopTitle']); await at(); return drawn;
      };
      {
        await stopAsked(); await cover(); await key('y'); await key('Y'); await sleep(300); const hid = [await stops(), await open()];
        await b.evaluate(save); await until(() => !document.querySelector('.secret-decline')); for (let i = 0; i < 6; i++) await key('y'); await sleep(300); const left = [await open(), await stops()]; if (await ready()) await key('y'); await sleep(400);
        is(`${w}, "Stop the session" under a request for a secret: y stops nothing, nor as that goes, and after a pause stops it, once`, [0, [en['sess.stopTitle'], en['secrets.request']], [en['sess.stopTitle']], 0, 1], [...hid, ...left, await stops()]);
        const r = await steady(async () => { await stopAsked(); await cover(); if (!await drum(await middle(STOP), save)) return null; const n = [await stops(), await open()]; if (await ready()) { await settled(); await tap(await middle(STOP)); } await sleep(400); return { n, one: await stops() }; });
        is(`${w}, "Stop the session" under a request for a secret: 45 taps where its button stands, while that goes, stop nothing, and one after a pause stops it, once`, [[0, [en['sess.stopTitle']]], 1], [r.n, r.one]);
        await stopAsked(); await cover(); await watch(); await b.evaluate(save); await must('the first frame without the cover', () => __top.first);
        const first = await b.evaluate(() => __top.first); if (shots) { await b.evaluate(() => { __top.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; }); await settled(); await sleep(250); await shot(`question-${w}-uncovered`); await b.evaluate(() => { clearInterval(__top.keep); return true; }); await stopAsked(); await cover(); await watch(); await b.evaluate(save); }
        is(`${w}, "Stop the session", uncovered: the first frame draws its button waiting, and it waits 1.5 s`, [[false], 'yes'], [first, await waited()]);
        for (const [how, press] of [['y', () => key('y')], ['a tap', async () => tap(await middle(STOP))]]) {
          const q = await steady(async () => { const drawn = await stopAsked(how === 'y' ? async () => {} : settled); await press(); const ms = await b.evaluate(() => performance.now() - __top.openedAt); await sleep(400); return ms < 650 ? { got: [drawn, await stops()] } : null; });
          is(`${w}, "Stop the session" just opened: its button is live in the first frame, and ${how} within 0.65 s stops it, once`, [true, 1], q.got ?? q.answered);
        }
      }
      {
        const REVIEW = '/reviews/-/work/2026-03-05_14-02-11', verdict = () => b.evaluate(() => document.querySelector('.review-verdict .btn')?.getAttribute('aria-pressed'));
        // From the list, as it is opened by hand: a review opened by its address takes neither key.
        const review = async () => { await load({ on: '.review-verdict .btn' }, '/reviews'); await must('the reviews', () => !!document.querySelector('.extra-card')); await b.evaluate((r) => { location.hash = `#${r}`; return true; }, REVIEW); await must('the review', () => !!document.querySelector('.review-verdict .btn')); await settled(); };
        if (w <= 900) {
          const got = [];
          for (const p of Object.values(PANELS)) { await review(); await show(p); await key('a'); await sleep(150); got.push(await verdict()); }
          await b.evaluate(() => { const m = document.querySelector('.main'); m.scrollTop = m.scrollHeight; return true; }); await sleep(200); await key('a'); await sleep(150); got.push(await verdict());
          await does(closes('.rail-head .x')); await sleep(200); await key('a'); await sleep(150);
          is(`${w}, a review under each panel: a approves nothing, nor with the verdict scrolled away, and does once the panel goes`, ['false', 'false', 'false', 'false', 'true'], [...got, await verdict()]);
        } else {
          await review(); await show(PANELS.assistant); await key('a'); await sleep(150); is(`${w}, a review beside the assistant's column: a approves it`, 'true', await verdict());
          // With both open and less room, the list of tasks floats over the middle of the page, and not over the verdict.
          await review(); await show(PANELS.assistant); await show(PANELS.tasks); await size(1100, 800); await settled(); await sleep(200);
          const lies = await b.evaluate(() => document.elementsFromPoint(innerWidth / 2, innerHeight / 2).some(n => n.matches('.rail'))); await key('a'); await sleep(150);
          is(`1100, a review with the list of tasks over the middle of the page and its verdict in view: a approves it`, [true, 'true'], [lies, await verdict()]); await size(w, h);
        }
      }

      // ── Esc ────────────────────────────────────────────────────────────────────────────────────
      // THE ONE UNDER HEARS THE KEY FIRST. A chat draws itself at every read, and its sheet then signs up again as the
      // last to hear a key. So where any sheet took Esc that heard it, the one on top was closed by luck. Nothing is
      // read from here on, and the sheet that comes up next is the last to sign up.
      const still = async () => { await b.evaluate(() => { __top.still = true; return true; }); await sleep(300); };
      const two = async (n, on, up, wantTop) => {
        await up(); const both = await open(); await key('Escape'); await sleep(400); const one = await open(), sent = await b.evaluate(() => __top.all()); await key('Escape'); await sleep(400);
        is(`${w}, ${n}: Esc closes the one on top, and the next one the other`, [[CHAT_ASKS, on], [CHAT_ASKS], wantTop, []], [both, one, sent, await open()]);
      };
      const NOTICE = en['notice.title'], KEYS = en['secrets.request'];
      await two('a request for a secret over a chat\'s request', KEYS, async () => { await uncovered(chat); await still(); await cover(); await secretReady(); }, ['top=decline']);
      await two('a passkey notice over a chat\'s request', NOTICE, async () => { await uncovered(chat, { passkeys: [{ ...PASSKEY, id: 'top' }], hold: { passkeys: true } }); await still(); await b.evaluate(() => { __top.hold = {}; return true; }); await must('the notice', () => !!document.querySelector('.notice-answers')); await settled(); }, []);
      await two('a passkey notice that was there before the chat\'s request', NOTICE, async () => { await quiet({ passkeys: [{ ...PASSKEY, id: 'top' }] }); await must('the notice', () => !!document.querySelector('.notice-answers')); await comes(); }, []);
      {
        await uncovered(chat); await still(); await cover(); await key('Escape'); await sleep(200);
        is(`${w}, Esc on a request for a secret that has just come up: it still waits, and nothing under it closes either`, [[CHAT_ASKS, KEYS], []], [await open(), await b.evaluate(() => __top.all())]);
      }
      {
        // IN THE MOMENT IT IS IN THE PAGE, before a frame or a timer: a press by the clock lands there now and then,
        // where nothing moves (reduced motion) and the first frame is late. So it is made from the page, as the node
        // comes in. What is under it is covered from that step on, and it hears its own key from there too.
        const inTheMoment = async (sel, keys, go, ...a) => {
          await b.evaluate((q, ks) => {
            __top.pressed = false; const o = new MutationObserver(() => {
              if (!document.querySelector(q)) return; o.disconnect();
              for (const k of ks) (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
              __top.pressed = true;
            }); o.observe(document, { childList: true, subtree: true }); return true;
          }, sel, keys);
          await b.evaluate(go, ...a); await must(`${sel}, and the press in that moment`, () => __top.pressed); await sleep(300);
        };
        await uncovered(chat, { passkeys: [{ ...PASSKEY, id: 'top' }], hold: { passkeys: true } }); await inTheMoment('.notice-answers', ['1', 'Escape'], () => { __top.hold = {}; return true; });
        is(`${w}, a passkey notice in the moment it comes up over a chat's request: 1 answers nothing, and Esc closes the notice and not the request`, [[CHAT_ASKS], []], [await open(), await under()]);
        await load({}, '/p/acme-api'); const NEW = en['project.newSession']; await must('New session', (x) => [...document.querySelectorAll('.page button')].some(n => n.textContent.trim() === x), NEW);
        await b.evaluate((x) => { [...document.querySelectorAll('.page button')].find(n => n.textContent.trim() === x).click(); return true; }, NEW); await must('its list', () => !!document.querySelector('.modal button.select')); await settled();
        await b.evaluate(() => { const n = document.querySelector('.modal textarea'); n.value = 'a task'; n.dispatchEvent(new Event('input', { bubbles: true })); const s = document.querySelector('.modal button.select'); s.focus(); return true; });
        await inTheMoment('.select-list', ['Escape'], () => { document.querySelector('.modal button.select').click(); return true; });
        is(`${w}, a list in the moment it opens in New session: Esc closes the list, and the sheet stays with what was typed in it`, [false, 'a task'], [await there('.select-list'), await b.evaluate(() => document.querySelector('.modal textarea')?.value ?? 'no sheet')]);
        await load({ on: STOP }, '/p/acme-api/s/docs-pass'); await must('More', () => !!document.querySelector('.more-btn')); await settled(); await tap(await middle('.more-btn')); await must('the menu', (x) => [...document.querySelectorAll('.menu button')].some(n => n.textContent.trim() === x), en['sess.stopMenu']);
        await inTheMoment(STOP, ['y'], (x) => { [...document.querySelectorAll('.menu button')].find(n => n.textContent.trim() === x).click(); return true; }, en['sess.stopMenu']);
        is(`${w}, "Stop the session" in the moment it opens: y stops it, once`, 1, await stops());
        await quiet(); await attached(); await inTheMoment('.viewer', ['Escape'], () => { document.querySelector('.composer .att-view').click(); return true; });
        is(`${w}, a picture in the moment it opens: Esc closes it`, false, await there('.viewer:not([data-leaving])'));
      }
      if (w <= 900) {
        await beneath(chat, PANELS.assistant); await b.evaluate(() => { document.activeElement?.blur(); return true; }); await key('Escape'); await sleep(300);
        is(`${w}, Esc with the assistant's panel over a request: the request stays`, [[CHAT_ASKS], []], [await open(), await under()]);
        await beneath(chat, PANELS.menu); await search(); await sleep(300);
        is(`${w}, Esc in the menu's search: the menu goes, and the request under it stays`, [false, [CHAT_ASKS], []], [await there('.side.open'), await open(), await under()]);
      }
    }
    if (PART === 'panels') { is(`${w}: no page error`, [], errors); await b.close(); b = null; continue; }

    // ── every place that holds a request ─────────────────────────────────────────────────────────
    const WIDE = ['passkey', 'hold', 'secret'];
    for (const [kind, k] of Object.entries(UNDER)) {
      const n = `${w}, ${k.said}`, all = touch || kind === 'chat';
      if (!all && !WIDE.includes(kind)) continue;
      const r = await steady(async () => {
        await covered(k); const p = await middle(k.on, k.last);
        if (!await drum(p, going(k))) return null;
        return { answered: await under(), one: all ? await deliberate(k) : null };
      });
      is(`${n}, covered: 45 taps where its answer stands, while what covers it goes, answer nothing`, [], r.answered);
      if (all) is(`${n}, covered: ...then one tap after a pause answers it, once`, [k.gives], r.one ?? null);
      if (shots && ['chat', 'hold'].includes(kind)) {
        await covered(k); await shot(`${kind}-${w}-covered`);
        await b.evaluate(going(k)); await until(() => !document.querySelector('.scrim .secret-form'));
        await b.evaluate(() => { __top.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
        await settled(); await sleep(250); await shot(`${kind}-${w}-uncovered`);
      }
      if (!all) continue;
      await covered(k);
      // The chat's request has keys of its own, heard from anywhere on the page. Once the secret over it is ready too.
      const numbers = [];
      if (kind === 'chat') {
        await sleep(1600);
        for (const x of ['1', '2', '3']) await key(x);
        await sleep(200); numbers.push(await under(), await top());
        if (numbers.flat().length) await covered(k);
      }
      for (const x of ['Enter', 'Space']) { await b.evaluate((q, l) => { const all = document.querySelectorAll(q); all[l ? all.length - 1 : 0]?.focus(); return true; }, k.on, !!k.last); await key(x); }
      await sleep(200); const pressed = await under();
      if (kind === 'chat') is(`${n}, covered: the keys 1, 2 and 3 answer nothing, and nor do Enter and Space with the focus on its answer`, [[[], []], []], [numbers, pressed]);
      else is(`${n}, covered: Enter and Space with the focus on its answer answer nothing`, [], pressed);
      if (pressed.length) await covered(k);
      await watch(); await b.evaluate(going(k)); await must('the first frame without the cover', () => __top.first);
      const first = await b.evaluate(() => [__top.first.length > 0, __top.first.some(Boolean)]);
      is(`${n}, uncovered: the first frame already draws its answers waiting, and it waits 1.5 s`, [[true, false], 'yes'], [first, await waited()]);
    }

    // ── the button that was over the Yes ─────────────────────────────────────────────────────────
    const TALL = touch ? { ...UNDER.chat, stub: { prompt: prompt(18, [YES, NO('2')]) } } : { ...UNDER.chat, stub: { prompt: prompt(14) } };
    {
      const n = `${w}, a Yes right under the secret's "${en['secrets.decline']}"`;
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
        }, '.secret-decline', TALL.on);
        if (!p) return { answered: 'no Yes under the button', top: null };
        if (!await drum(p)) return null;
        return { answered: await under(), top: await top() };
      });
      is(`${n}: 45 taps on it answer the secret, once, and not the request`, [['top=decline'], []], [r.top ?? null, r.answered]);
    }

    // ── keys ─────────────────────────────────────────────────────────────────────────────────────
    const chat = UNDER.chat;
    {
      const n = `${w}, ${chat.said}`;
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
      // The one that goes with no press at all, which is the same at both widths.
      ...touch && { 'answered on another device': async () => { await covered(chat); await b.evaluate(() => { __top.keys = []; return true; }); } },
      'a passkey notice put away': async () => { await uncovered(chat, { passkeys: [{ ...PASSKEY, id: 'top' }], hold: { passkeys: true } }); await b.evaluate(() => { __top.hold = { keys: true }; return true; }); await must('the notice', () => !!document.querySelector('.enrol-notice')); await settled(); const x = '[role=dialog]:has(.enrol-notice) > header .x'; await must('its cross, ready', (q) => __top.live(document.querySelector(q)), x); await tap(await middle(x)); },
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
      await b.evaluate(save); await until(() => !document.querySelector('.scrim:not([data-leaving])'));
      await b.evaluate((p) => { __top.prompt = p; __top.cameAt = 0; __top.liveAt = 0; return true; }, chat.stub.prompt); await ready();
      const ms = await b.evaluate(() => Math.round(__top.liveAt - __top.cameAt));
      is(`${w}, a sheet that goes with no request under it: the request that comes next waits 0.7 s, as one that arrives`, 'yes', ms >= 650 && ms < 1300 ? 'yes' : `no: ${ms} ms`);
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
