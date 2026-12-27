// WHAT A GHOST LEARNED, as the owner sees it (web/ui/ghosts.jsx LearnCard and LearnList), drawn from the
// demo data in a headless Chrome at a phone's two widths and a desk's, in English and in Spanish:
//   - the day's summary is a card in the chat, each lesson with its Keep and Undo side by side and its line
//     whole ("Conservar" and "Deshacer" at 320 left it one letter wide), in the language the reading noted
//     and not the app's;
//   - two lessons can be answered one right after the other, and nothing in the card moves when they are;
//   - what each says then is one whole word or line, in either language ("Conservada" beside the room its
//     buttons keep came out as "Conservad" and "a"), and a long line breaks only between words;
//   - Edit has the same lessons with Undo, both ways, and the switch;
//   - a restart that only loads what it learned is not a line in the chat, and one that loads more is.
// The two routes behind them are ghost-learn-check.mjs's.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots, if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const words = (W) => Object.keys(W).filter(k => k.startsWith('ghosts.learn.')).sort();
is('every word of it is in both languages', words(en), words(es));

// The demo's lessons, moved to the ghost that has a conversation, dated now, and noted as written in `card`.
const STUB = `(() => {
  const real = window.fetch.bind(window), card = localStorage.getItem('gls.card');
  window.fetch = async (u, o) => {
    const r = await real(u, o);
    if (!card || !String(u && u.url || u).includes('/fixtures/ghosts.json')) return r;
    const j = await r.json(), at = Math.floor(Date.now() / 1000), L = j.ghosts.find(x => x.lessons).lessons;
    for (const g of j.ghosts) delete g.lessons;
    L.days[0].at = at - 60; L.days[0].lang = card;
    Object.assign(j.ghosts.find(x => x.slug === 'steady-heron'), { lessons: L, reloaded: [{ at: at - 50, why: ['lessons'] }, { at: at - 40, why: ['lessons', 'name'] }] });
    return new Response(JSON.stringify(j), { status: 200 });
  };
})();`;
const srv = await serveDir(WEB);
let b = null;
try {
  b = await launch({ width: 390, height: 844, scale: 1, mobile: true });
  await b.call('Network.enable'); await b.call('Network.setBypassServiceWorker', { bypass: true });
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const errors = [];
  b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
  const until = async (fn, ...a) => { for (let i = 0; i < 80; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(75); } return null; };
  const open = async (lang, card) => {
    await b.call('Page.navigate', { url: `${srv.base}/blank` });
    await until(() => document.readyState === 'complete');
    await b.evaluate((l, c) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gf.base', 'fixtures'); localStorage.setItem('gfw.lang', l); localStorage.setItem('gls.card', c); }, lang, card);
    await b.call('Page.navigate', { url: `${srv.base}/#/ghosts/steady-heron` });
    await until(() => { [...document.querySelectorAll('button')].find(x => /continue without|continuar sin/i.test(x.textContent))?.click(); return !!document.querySelector('.app'); });
    return !!await until(() => !!document.querySelector('.ghost-lessons li'));
  };
  const shot = async (n) => { if (shots) fs.writeFileSync(path.join(shots, `${n}.png`), Buffer.from((await b.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
  // Each lesson: its sentence, its line, its buttons that can be seen.
  const card = () => b.evaluate(() => [...document.querySelectorAll('.ghost-lessons li')].map(li => [li.querySelector('.ghost-hold-what').textContent, [...li.querySelectorAll('.ghost-hold-why')].find(x => getComputedStyle(x).visibility !== 'hidden').textContent.trim(),
    [...li.querySelectorAll('button')].filter(x => getComputedStyle(x).visibility !== 'hidden').map(x => x.textContent.trim())]));
  // Each of `texts` put in each line of the card that can be seen (`end`: the ones that say what was done), and
  // what does not hold there: a word on two lines, one past its row's edge, or an end word that wraps at all.
  const broken = (texts, end) => b.evaluate((list, last) => {
    const out = [];
    for (const [n, li] of [...document.querySelectorAll('.ghost-lessons li')].entries()) {
      const at = [...li.querySelectorAll('.ghost-hold-why')].find(x => getComputedStyle(x).visibility !== 'hidden' && !!x.querySelector('svg') === last);
      const node = at && [...at.childNodes].find(x => x.nodeType === 3), edge = li.querySelector('.ghost-lesson-row').getBoundingClientRect();
      if (!node) { out.push(`${n}: no line`); continue; }
      const was = node.nodeValue;
      for (const t of list) {
        node.nodeValue = t;
        const rects = (a, z) => { const r = document.createRange(); r.setStart(node, a); r.setEnd(node, z); return [...r.getClientRects()].filter(x => x.width > 0); };
        const lines = new Set(rects(0, t.length).map(x => Math.round(x.top))).size;
        if (last && lines !== 1) out.push(`${n}: "${t}" on ${lines} lines`);
        for (const m of t.matchAll(/\S+/g)) { const r = rects(m.index, m.index + m[0].length); if (new Set(r.map(x => Math.round(x.top))).size !== 1 || r.some(x => x.right > edge.right + 1 || x.left < edge.left - 1)) out.push(`${n}: "${m[0]}" of "${t}"`); }
      }
      node.nodeValue = was;
    }
    return out;
  }, texts, end);
  const place = () => b.evaluate(() => [...document.querySelectorAll('.ghost-lessons li, .ghost-lessons li button')].map(x => { const r = x.getBoundingClientRect(), t = document.querySelector('.ghost-lessons').getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y - t.y)},${Math.round(r.height)}`; }).join(' '));
  const press = (i, label) => b.evaluate((n, l) => { const x = [...document.querySelectorAll('.ghost-lessons li')][n]?.querySelectorAll('button'); [...(x || [])].find(e => e.textContent.trim() === l)?.click(); }, i, label);
  for (const [w, h, lang, W] of [[320, 780, 'es', es], [320, 780, 'en', en], [390, 844, 'en', en], [390, 844, 'es', es], [1280, 800, 'es', es], [1280, 800, 'en', en]]) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    const n = `${w} ${lang}`, L = (k) => W[`ghosts.learn.${k}`];
    // The app in the other language: the card keeps the one the reading noted.
    if (!await open(lang === 'es' ? 'en' : 'es', lang)) { is(`${n}: the summary is drawn in the chat`, true, false); continue; }
    const fit = await b.evaluate(() => [...document.querySelectorAll('.ghost-lesson-row')].map(r => {
      const y = [...r.querySelectorAll('button')].map(x => Math.round(x.getBoundingClientRect().top)), s = r.querySelector('.ghost-hold-why').getBoundingClientRect(), c = r.closest('.bubble').getBoundingClientRect();
      return new Set(y).size === 1 && s.width >= 70 && r.scrollWidth <= r.clientWidth && r.getBoundingClientRect().right <= c.right;
    }));
    is(`${n}: the day's summary, in the language they write in: what it learned with Keep and Undo, and what it put away with Undo, and why`,
       [L('lead'), [L('new'), [L('keep'), L('undo')]], [L('new'), [L('keep'), L('undo')]], [L('away.contradicted'), [L('undo')]], L('setting')],
       [await b.evaluate(() => document.querySelector('.ghost-lessons').previousElementSibling.textContent), ...(await card()).map(x => x.slice(1)), await b.evaluate(() => document.querySelector('.ghost-lesson-setting')?.textContent)]);
    is(`${n}: ...the two buttons on one line, their line at least a word wide, and all of it inside the card`, [true, true, true], fit);
    await until(() => [...document.querySelectorAll('.ghost-lessons button')].every(x => x.getAttribute('aria-disabled') !== 'true'));
    const LONG = ['new', 'away.contradicted', 'away.kept', 'away.unused', 'away.full'], END = ['kept', 'undone', 'back', 'away'];
    is(`${n}: ...and every line it can say beside its buttons breaks only between words, inside the card`, [], await broken(LONG.map(L), false));
    const before = await place();
    await press(1, L('keep')); await sleep(120); await press(0, L('undo')); await sleep(120); await press(2, L('undo'));
    await until((k) => [...document.querySelectorAll('.ghost-lessons li')].at(-1).textContent.includes(k), L('back'));
    is(`${n}: ...answered one right after the other, each says what was done, and nothing in the card moved`, [[L('undone'), []], [L('kept'), []], [L('back'), []], true],
       [...(await card()).map(x => x.slice(1)), before === await place()]);
    is(`${n}: ...each in whole words on one line, whichever of the four it is`, [], await broken(END.map(L), true));
    await shot(`card-${w}-${lang}`);
    const tall = () => b.evaluate(() => Math.round(document.querySelector('.ghost-lessons').getBoundingClientRect().height)), was = await tall();
    await b.evaluate(() => { location.hash = '/ghosts/amber-otter'; }); await until(() => !document.querySelector('.ghost-lessons'));
    await b.evaluate(() => { location.hash = '/ghosts/steady-heron'; }); await until(() => !!document.querySelector('.ghost-lessons li'));
    is(`${n}: ...and opened again later it says the same, with no button and no hole where one was`, [[L('undone'), []], [L('kept'), []], [L('back'), []], 0, true],
       [...(await card()).map(x => x.slice(1)), await b.evaluate(() => document.querySelectorAll('.ghost-lessons button').length), await tall() < was - 60]);
    await shot(`later-${w}-${lang}`);
  }
  is('a restart that only loads what it learned is no line in the chat; one that loads more is, naming both', [es['ghosts.event.reloaded'].replace('{what}', `${es['ghosts.reload.lessons']}, ${es['ghosts.reload.name']}`)],
     await b.evaluate(() => [...document.querySelectorAll('.ghost-reload')].map(p => [...p.children].find(x => !x.ariaHidden)?.textContent)));
  // Edit, Routines: opened on a clean page, at a phone's width.
  await b.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await open('es', 'es');
  await until(() => { document.querySelector('.btn.ghost-edit')?.click(); return !!document.getElementById('ghost-tab-routines'); });
  await b.evaluate(() => { document.getElementById('ghost-tab-routines').click(); });
  const list = () => b.evaluate(() => [...document.querySelectorAll('.ghost-learnt li')].map(li => [li.querySelector('.ghost-skill > span').textContent, li.classList.contains('is-away'), li.querySelector('button')?.textContent.trim()]));
  const [one, two, three] = ['Put the messages that need an answer today first.', 'Keep the list under ten lines.', 'Write the list in two columns.'], U = es['ghosts.learn.undo'];
  is('Edit has them under What it learned: in use first, then put away, each with Undo, and the switch on', [[[one, false, U], [two, false, U], [three, true, U]], es['ghosts.learn.title'], true],
     [await list(), await b.evaluate(() => document.querySelector('.ghost-learnt h3')?.textContent), await b.evaluate(() => document.getElementById('ghost-sw-learn')?.checked)]);
  const undo = (text) => b.evaluate((x) => { [...document.querySelectorAll('.ghost-learnt li')].find(li => li.textContent.includes(x))?.querySelector('button').click(); }, text);
  await undo(two); await until((x) => [...document.querySelectorAll('.ghost-learnt li.is-away')].some(li => li.textContent.includes(x)), two);
  const gone = await list();
  await undo(two); await until((x) => [...document.querySelectorAll('.ghost-learnt li:not(.is-away)')].some(li => li.textContent.includes(x)), two);
  is('...Undo puts one away and Undo again brings it back', [[one, two + '*', three + '*'], [one, two, three + '*']], [gone, await list()].map(l => l.map(x => x[0] + (x[1] ? '*' : '')).sort((a, c) => [one, two, three].findIndex(t => a.startsWith(t)) - [one, two, three].findIndex(t => c.startsWith(t)))));
  await b.evaluate(() => document.getElementById('ghost-sw-learn').click());
  is('...and the switch goes off, with the list still there and dimmed', [true, 3], [!!await until(() => !document.getElementById('ghost-sw-learn').checked && !!document.querySelector('.ghost-learnt .is-off')), (await list()).length]);
  await shot('edit-390-es');
  is('no page error', '', errors.join(' | '));
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
