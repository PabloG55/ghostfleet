// A SESSION AS A GHOST, as the owner makes one and turns it back (web/ui/ghost-links.jsx, ghosts.jsx), from the
// demo data in a headless Chrome at a phone's width and a desk's, in English and in Spanish:
//   - New ghost has From a session under it; it lists the open sessions, and one tap and a name makes one;
//   - its row and its chat are a ghost's, with the lead's own conversation, a mark that it is a session and no
//     introduction; the memory line does not count it;
//   - its Edit has no Ask me first, and both sheets say what its permissions are and that a payment asks;
//   - Turn back takes one press, and the session is offered again;
//   - one its owner closed says so with no Start, one that was lost has Reopen, one whose fleet missed a read
//     keeps its chat, and Stop is the session's own.
// The routes behind it are ghost-links-check.mjs's.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots, if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const words = (W) => Object.keys(W).filter(k => /^ghosts\.(link\.|new\.say)/.test(k)).sort();
is('every word of it is in both languages', words(en), words(es));
const fx = (f) => JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', f), 'utf8'));
const FIRST = fx('session-acme-api-master.json').messages.find(m => m.role === 'user').text, OPEN = fx('ghost-sessions.json').sessions.map(s => s.project_name);
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);

// `gls.state`: a ghost made from acme-api's lead is there already, in that state. `gls.full`: no room for a new one.
// `gls.cap`: a cap on how many run at once, which is when the memory line says how many there are.
const STUB = `(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const r = await real(u, o), state = localStorage.getItem('gls.state'), full = localStorage.getItem('gls.full'), cap = Number(localStorage.getItem('gls.cap'));
    if ((!state && !full && !cap) || !String(u && u.url || u).includes('/fixtures/ghosts.json')) return r;
    const j = await r.json(), no = state === 'closed' || state === 'unknown';
    if (cap) j.memory = { ...j.memory, cap };
    if (full) j.memory = { ...j.memory, known: true, full: true, why: 'memory' };
    if (state) j.ghosts.push({ ...j.ghosts[0], name: 'Notes', slug: 'notes', color: 'green', about: '', principal: false, setup: null, linked: true, msg: '', role: '', routines: [], project: 'acme-api', project_name: 'acme-api', session: 'master',
      status: state, age: no ? null : 40, card: no ? null : { name: 'master', status: state === 'lost' ? 'idle' : state, agent: localStorage.getItem('gls.agent') || 'claude', age: 40, asleep: false, lost: state === 'lost', exited: false, lead: true } });
    return new Response(JSON.stringify(j), { status: 200 });
  };
})();`;
const srv = await serveDir(WEB);
let b = null;
try {
  b = await wholeApp(launch({ width: 390, height: 844, scale: 1, mobile: true }));
  await b.call('Network.enable'); await b.call('Network.setBypassServiceWorker', { bypass: true });
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const errors = [];
  b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
  const until = async (fn, ...a) => { for (let i = 0; i < 80; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(75); } return null; };
  const size = (w) => b.call('Emulation.setDeviceMetricsOverride', { width: w, height: w < 700 ? 844 : 800, deviceScaleFactor: 1, mobile: w < 700 });
  const open = async (lang, hash, more = {}) => {
    await b.call('Page.navigate', { url: `${srv.base}/blank` });
    await until(() => document.readyState === 'complete');
    await b.evaluate((l, x) => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries({ 'gf.base': 'fixtures', 'gfw.lang': l, ...x })) localStorage.setItem(k, v); }, lang, more);
    await b.call('Page.navigate', { url: `${srv.base}/#${hash}` });
    await until(() => { [...document.querySelectorAll('button')].find(x => /continue without|continuar sin/i.test(x.textContent))?.click(); return document.querySelectorAll('a.ghost-row').length >= 3; });
  };
  const shot = async (n) => { if (!shots) return; await sleep(300); fs.writeFileSync(path.join(shots, `${n}.png`), Buffer.from((await b.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
  const press = (label, within = 'body') => b.evaluate((l, w) => { const x = [...document.querySelectorAll(`${w} button, ${w} a.btn`)].find(e => e.textContent.trim() === l && !e.disabled); x?.click(); return !!x; }, label, within);
  const there = (sel) => until((s) => !!document.querySelector(s), sel);
  const type = (sel, v) => b.evaluate((s, x) => { const i = document.querySelector(s); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); }, sel, v);
  // The sheet as it is read, and whether all of it fits its width.
  const sheet = () => b.evaluate(() => { const m = document.querySelector('.modal'); return m && { text: m.innerText.replace(/\s+/g, ' '), fits: [m, ...m.querySelectorAll('*')].every(e => e.tagName === 'INPUT' || e.closest('.fship, svg') || getComputedStyle(e).display === 'inline' || e.scrollWidth <= e.clientWidth + 1 || !e.clientWidth), btns: [...m.querySelectorAll('footer button')].map(x => x.textContent.trim()) }; });
  const lift = () => b.evaluate(() => { const f = document.querySelector('.ghost-link > footer'), x = f?.querySelector('button'); return x ? Math.round(x.getBoundingClientRect().top - f.getBoundingClientRect().top) >= 12 : null; });
  const row = () => b.evaluate(() => { const a = [...document.querySelectorAll('a.ghost-row')].find(x => x.getAttribute('href').endsWith('/notes')); return a && [a.querySelector('.ghost-name'), a.querySelector('.ghost-st'), a.querySelector('.ghost-row-role')].map(x => x.textContent.trim()); });
  const foot = () => b.evaluate(() => document.querySelector('.ghost-count')?.textContent.trim());
  const head = () => b.evaluate(() => ({ name: document.querySelector('.ghost-chat h2 .ghost-name')?.textContent, on: document.querySelector('.ghost-chat h2 .ghost-on')?.textContent, turn: document.querySelector('.ghost-chat .ghost-turn')?.textContent ?? null, st: document.querySelector('.ghost-chat .ghost-head-line .ghost-st')?.textContent }));

  for (const [w, lang, W] of [[390, 'en', en], [390, 'es', es], [1280, 'en', en], [1280, 'es', es]]) {
    const n = `${w} ${lang}`, T = (k, v = {}) => fill(W[`ghosts.${k}`], v);
    await size(w); await open(lang, '/ghosts', { 'gls.cap': '8' });
    const was = await foot();
    await press(T('new'), '.ghost-roster-head'); await there('.ghost-from');
    const s1 = await sheet();
    is(`${n}: New ghost says what a new one does, and has From a session beside it`, [true, true, [W['common.cancel'], T('host.make')], true], [s1?.text.includes(T('new.say')), s1?.text.includes(T('link.from')), s1?.btns, s1?.fits]);
    await shot(`new-${w}-${lang}`);
    await press(T('link.from'), '.modal'); await there('.ghost-link-row');
    const list = () => b.evaluate(() => [...document.querySelectorAll('.ghost-link-row')].map(r => r.querySelector('.ghost-link-name').textContent));
    const s2 = await sheet();
    is(`${n}: ...which lists the open sessions, says it stays the same one, and fits`, [OPEN, true, true], [await list(), s2?.text.includes(T('link.pick')), s2?.fits]);
    await shot(`pick-${w}-${lang}`);
    await b.evaluate(() => document.querySelector('.ghost-link-row').click()); await there('#ghost-link-name');
    const s3 = await sheet();
    is(`${n}: ...then its name, filled in, and what holds for its permissions: none of Ask me first, and a payment always`, ['acme-api', true, [W['common.back'], T('link.make')], true],
       [await b.evaluate(() => document.querySelector('#ghost-link-name').value), s3?.text.includes(T('link.keeps')), s3?.btns, s3?.fits]);
    await shot(`name-${w}-${lang}`);
    await type('#ghost-link-name', 'Notes'); await sleep(60); await press(T('link.make'), '.modal');
    await until((t) => location.hash === '#/ghosts/notes' && [...document.querySelectorAll('.ghost-chat .msg')].some(m => m.textContent.includes(t)), FIRST);
    is(`${n}: made, its chat opens on the session's own conversation, marked as a session, with no introduction`, [true, { name: 'Notes', on: T('link.badge'), turn: null, st: W['status.ready'] }, false],
       [await b.evaluate((t) => [...document.querySelectorAll('.ghost-chat .msg')].some(m => m.textContent.includes(t)), FIRST), await head(), await b.evaluate(() => !!document.querySelector('.ghost-intro'))]);
    is(`${n}: ...its row says whose session it is, and the memory line, which counts them under a cap, is as it was`, [['Notes', W['status.ready'], T('link.of', { project: 'acme-api' })], was, true], [await row(), await foot(), was.includes('8')]);
    await shot(`chat-${w}-${lang}`);
    await b.evaluate(() => document.querySelector('.btn.ghost-edit').click()); await there('.ghost-link-back');
    const s4 = await sheet();
    is(`${n}: its Edit has a name, a color and a line, no Ask me first to set, and says what holds instead`, [0, 2, true, true, true],
       [await b.evaluate(() => document.querySelectorAll('.modal [role=tab], .modal [role=switch]').length), await b.evaluate(() => document.querySelectorAll('.modal input').length), s4?.text.includes(T('link.keeps')), s4?.fits, await lift()]);
    await shot(`edit-${w}-${lang}`);
    await type('.modal .ghost-about', 'Keeps my notes'); await sleep(60); await press(T('form.save'), '.modal');
    await until(() => !document.querySelector('.modal') && [...document.querySelectorAll('.ghost-row-role')].some(x => x.textContent === 'Keeps my notes'));
    is(`${n}: ...saved, its row says it`, ['Notes', W['status.ready'], 'Keeps my notes'], await row());
    await b.evaluate(() => document.querySelector('.btn.ghost-edit').click()); await there('.ghost-link-back');
    await press(T('link.back'), '.modal'); await until(() => !document.querySelector('.modal') && ![...document.querySelectorAll('a.ghost-row')].some(a => a.getAttribute('href').endsWith('/notes')));
    is(`${n}: turned back in one press, it is out of the list and nobody is left on its page`, [null, true], [await row() || null, await b.evaluate(() => location.hash === '#/ghosts')]);
    await press(T('new'), '.ghost-roster-head'); await there('.ghost-from'); await press(T('link.from'), '.modal'); await there('.ghost-link-row');
    is(`${n}: ...and is offered again`, OPEN, await list());
  }
  for (const [w, lang, W] of [[390, 'es', es], [1280, 'en', en]]) {
    const n = `${w} ${lang}`, T = (k, v = {}) => fill(W[`ghosts.${k}`], v), at = { name: 'Notes', project: 'acme-api' };
    const box = () => b.evaluate(() => { const x = document.querySelector('.ghost-chat .ghost-stopped'); return x && [[...x.querySelectorAll('p')].map(p => p.textContent), [...x.querySelectorAll('.btn')].map(e => e.textContent.trim())]; });
    await size(w);
    await open(lang, '/ghosts/notes', { 'gls.state': 'closed' }); await there('.ghost-chat .ghost-stopped');
    is(`${n}: closed by its owner, it is still listed and says so, with the way to its project and no Start`, [T('link.closed'), [T('link.closedSay', at), T('link.closedHint', at)], [T('link.open', at)]], [(await row())?.[1], ...(await box() || [])]);
    await shot(`closed-${w}-${lang}`);
    await press(T('link.open', at), '.ghost-chat'); is(`${n}: ...which that button opens`, true, !!await until(() => location.hash === '#/p/acme-api'));
    // In Ghosts-only its page of the project is one step further, and the button is there all the same.
    await open(lang, '/ghosts/notes', { 'gls.state': 'closed', 'gf.fixture.uimode': 'ghosts' }); await there('.ghost-chat .ghost-stopped');
    const alone = await box(); await shot(`closed-ghosts-${w}-${lang}`);
    await press(T('link.open', at), '.ghost-chat'); await there('.scrim .modal');
    const said1 = await b.evaluate(() => [document.querySelector('.scrim .modal')?.getAttribute('aria-label') ?? null, location.hash]); await shot(`closed-ghosts-asked-${w}-${lang}`);
    await until(() => { const x = [...document.querySelectorAll('.scrim .modal footer .btn')]; return x.length > 0 && x.every(e => !e.getAttribute('aria-disabled')); });   // it takes no answer as it arrives
    await press(W['mode.elsewhere.go'], '.scrim .modal');
    is(`${n}: ...and in Ghosts-only too, where it says the project is in the projects and goes there in one press`, [[T('link.open', at)], [W['mode.elsewhere.title'], '#/ghosts/notes'], true],
       [alone?.[1], said1, !!await until(() => location.hash === '#/p/acme-api')]);
    await open(lang, '/ghosts/notes', { 'gls.state': 'unknown' }); await there('.ghost-chat .ghost-stopped');
    is(`${n}: a fleet that did not answer is not "not open"`, [[T('link.unknownSay', at), T('link.unknownHint', at)], []], await box());
    await open(lang, '/ghosts/notes', { 'gls.state': 'working' }); await there('.ghost-chat .msg');
    is(`${n}: at work, its one control is Stop`, W['sess.stopTurn'], (await head()).turn);
    await b.evaluate(() => localStorage.setItem('gls.state', 'unknown'));
    await until((t) => document.querySelector('.ghost-chat .ghost-head-line .ghost-st')?.textContent === t, W['status.unknown']);
    is(`${n}: ...and when its fleet misses a read, its chat stays`, [W['status.unknown'], null, true], [(await head()).st, await box(), await b.evaluate((t) => [...document.querySelectorAll('.ghost-chat .msg')].some(m => m.textContent.includes(t)), FIRST)]);
    await open(lang, '/ghosts/notes', { 'gls.state': 'working' }); await there('.ghost-chat .ghost-turn');
    await b.evaluate(() => document.querySelector('.ghost-chat .ghost-turn').click()); await sleep(500);
    is(`${n}: ...pressed, it is the session's own interrupt, which a ghost's Stop would refuse here`, '', await b.evaluate(() => [...document.querySelectorAll('.toast')].map(x => x.textContent.trim()).join(' | ')));
    await open(lang, '/ghosts/notes', { 'gls.state': 'lost' }); await there('.ghost-chat .ghost-turn');
    is(`${n}: lost by the machine, it can be reopened from here`, W['sess.reopen'], (await head()).turn);
    const mark = () => b.evaluate(() => document.querySelector('.ghost-chat h2 .ghost-computer-badge')?.textContent ?? null), said = [];
    for (const agent of ['claude', 'codex']) {
      await open(lang, '/ghosts/notes', { 'gls.state': 'ready', 'gls.agent': agent }); await there('.ghost-chat .msg');
      const m = await mark(); await shot(`agent-${agent}-${w}-${lang}`);
      await b.evaluate(() => document.querySelector('.btn.ghost-edit').click()); await there('.ghost-link-back');
      const x = await sheet(); said.push([m, x?.text.includes(T('link.keeps')), x?.text.includes(T('link.notAsked'))]);
    }
    is(`${n}: switched to another agent, which cannot ask, its header and its Edit say so in place of the promise`, [[null, true, false], [T('link.notAskedShort'), false, true]], said);
    await open(lang, '/ghosts', { 'gls.full': '1' }); await press(T('new'), '.ghost-roster-head'); await there('.ghost-from');
    is(`${n}: with no memory for a new one, a session can still be made a ghost, and Make it looks shut`, ['true', false],
       await b.evaluate((m) => [[...document.querySelectorAll('.modal footer button')].find(x => x.textContent.trim() === m)?.getAttribute('aria-disabled'), document.querySelector('.ghost-from .btn')?.disabled ?? null], T('host.make')));
    await shot(`full-${w}-${lang}`);
  }
  is('no page error', '', errors.join(' | '));
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
