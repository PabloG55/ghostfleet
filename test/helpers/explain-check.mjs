#!/usr/bin/env node
// test/helpers/explain-check.mjs — "Explícame": what waits on the person, and the plain-words
// explanation of one item, in a real browser at a phone's width and at a desk's.
//
//     node test/helpers/explain-check.mjs            rows for test/run.sh
//     SHOTS=<dir> node test/helpers/explain-check.mjs   ...and a PNG of each state, for a look
//
// One "name <US> want <US> got" row per check; test/run.sh does the comparing.
//
// WHAT IT PINS, against web/fixtures/waiting.json in the fixture backend (web/api.js):
//   - every item for the person is a card, each numbered question its own, with an Explain
//     button on every one and the question's options on its card;
//   - Explain sends ONE request (fleet_ledger explain, for that item of that session), and the
//     answer opens in a SHEET on a phone (anchored to the bottom, full width) and a DIALOG at a
//     desk (centred), never inline in the list;
//   - the sheet says it is asking while the session has not answered, says the session is busy
//     and the request waits when it is mid-turn, and shows the explanation once it arrives;
//   - the item's options sit in the sheet, and choosing one answers the item: the reply goes to
//     the session quoting the item, the ledger marks it answered with that option, and it leaves
//     the list.
//   - WHAT AN ITEM IS ABOUT (`plain`) is on its card, options or none, in the card's first frame:
//     nothing arrives later and moves the list. A long one is cut to six lines there and whole at
//     the top of the Reply window, between the question and the hint; an item with none has no box
//     in either. The reply the session gets never carries it.
//   - a DECISION CARD (an item asked with fleet-ledger ask) carries its plain-words explanation on
//     the card itself, with no Explain to wait for; its options are buttons, the recommended one
//     the card's one primary and labelled; and ONE tap on an option answers it the same way:
//     the session told first, quoting the item, then the ledger, and the card leaves the list.
// Each was watched red, rebuilt from the mutated source: the sheet class taken off Modal (the
// phone row fails on its anchor and nothing else), the options dropped from the sheet (14 rows),
// the ledger's answer call removed from queue.jsx (4), and Explain sending nothing (10). The
// context's: About taken off the card (11 rows), off the window (8), drawn a frame late, drawn empty
// with nothing to say, and the clamp gone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, serveDir } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const SHOTS = process.env.SHOTS || '';
const done = (code) => { process.stdout.write(rows.join('\n') + (rows.length ? '\n' : '')); process.exit(code); };

let b = null, srv = null;
try {
  srv = await serveDir(WEB);
  try {
    b = await wholeApp(launch({ width: 1280, height: 800, scale: 1, mobile: false,
      args: ['--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'] }));
  } catch (e) {
    if (/no chrome/i.test(String(e && e.message))) { process.stdout.write('no chrome\n'); process.exit(0); }
    throw e;
  }
  await b.call('Network.setBypassServiceWorker', { bypass: true });
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') console.error('page threw:', ((p.exceptionDetails && (p.exceptionDetails.exception?.description || p.exceptionDetails.text)) || '').split('\n')[0]);
  });
  const base = srv.base;
  async function until(cond, ms = 6000) {
    const t0 = Date.now();
    let v = await cond();
    while (!v && Date.now() - t0 < ms) { await sleep(80); v = await cond(); }
    return v;
  }
  let touch = false;
  async function press(x, y) {
    if (touch) {
      await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
    await sleep(250);
  }
  // The centre of the first `sel` inside a card whose text has `card`, whose own text starts with `text`, once
  // it takes a tap: an answer that has just come up waits (ui.jsx useStill).
  // A wheel before the scroll, as a hand would: until one, the page holds the place its entry was left
  // at (web/ui/history.js) and moves the button back out from under the tap.
  const centreOf = (sel, text = '', card = '') => b.evaluate((s, tx, cd) => {
    const scope = cd ? [...document.querySelectorAll('.foryou-card')].filter(c => c.textContent.includes(cd)) : [document];
    const n = scope.flatMap(c => [...c.querySelectorAll(s)]).find(x => !tx || x.textContent.trim().startsWith(tx));
    if (!n || n.getAttribute('aria-disabled') === 'true') return null;
    dispatchEvent(new Event('wheel'));
    n.scrollIntoView({ block: 'nearest' });
    const r = n.getBoundingClientRect();
    return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }, sel, text, card);
  async function tap(sel, text = '', card = '') {
    const p = await until(() => centreOf(sel, text, card), 4000);
    if (!p) return false;
    await press(p.x, p.y);
    return true;
  }
  // With `card`, that card in the middle of the picture (the wheel: centreOf, above).
  async function shot(name, card = '') {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    if (card) {
      await b.evaluate((q) => {
        dispatchEvent(new Event('wheel'));
        [...document.querySelectorAll('.foryou-card')].find(c => c.textContent.includes(q))?.scrollIntoView({ block: 'center', behavior: 'instant' });
      }, card);
      await sleep(100);
    }
    const r = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
  }
  const audit = () => b.evaluate(async () => (await import(location.origin + '/api.js')).auditLog().map(r => ({ tool: r.tool, args: r.args })));
  const cards = () => b.evaluate(() => [...document.querySelectorAll('.foryou-card')].map(c => ({
    head: (c.querySelector('h3') || {}).textContent || '',
    text: c.textContent,
    explain: [...c.querySelectorAll('.foryou-actions button')].some(x => x.textContent.trim() === 'Explain'),
    options: [...c.querySelectorAll('.foryou-options li')].map(x => x.textContent.trim()),
    plain: ((c.querySelector('.foryou-plain') || {}).textContent || '').trim(),
    abouts: c.querySelectorAll('.foryou-plain').length,
    // each option button: its line, and whether it is a primary carrying the Recommended label
    choices: [...c.querySelectorAll('.foryou-choices button')].map(x => `${(x.querySelector('.foryou-choice') || {}).textContent || ''}${x.classList.contains('primary') ? ' [primary]' : ''}${x.querySelector('.foryou-rec') ? ` [${x.querySelector('.foryou-rec').textContent}]` : ''}`),
    primaries: c.querySelectorAll('.btn.primary').length,
  })));
  // The context where it is drawn: its box, its whole height against what shows of it, its lines.
  const about = (sel, card = '') => b.evaluate((s, cd) => {
    const scope = cd ? [...document.querySelectorAll('.foryou-card')].find(c => c.textContent.includes(cd)) : document;
    const n = scope && scope.querySelector(s);
    if (!n) return null;
    const line = parseFloat(getComputedStyle(n).lineHeight);
    return { text: n.textContent, cut: n.scrollHeight > n.clientHeight + 1, lines: Math.round(n.clientHeight / line), over: n.scrollWidth > n.clientWidth + 1 };
  }, sel, card);
  const windowParts = () => b.evaluate(() => [...(document.querySelector('.scrim > .modal .modal-body') || { children: [] }).children].map(n =>
    n.classList.contains('foryou-plain') ? 'about' : n.classList.contains('muted') ? 'hint' : n.classList.contains('field') ? 'field' : n.tagName === 'P' ? 'question' : n.tagName));
  const sheet = () => b.evaluate(() => {
    const m = document.querySelector('.scrim > .modal');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return {
      sheet: m.classList.contains('sheet'), title: ((m.querySelector('header h2') || {}).textContent || '').trim(),
      left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom), top: Math.round(r.top),
      vw: innerWidth, vh: innerHeight,
      status: ((m.querySelector('.explain-wait[role=status]') || {}).textContent || '').trim(),
      text: ((m.querySelector('.explain-text') || {}).textContent || '').trim(),
      options: [...m.querySelectorAll('.explain-options button')].map(x => x.textContent.trim()),
    };
  });

  async function fresh(size) {
    touch = size.touch;
    await b.call('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: size.touch });
    await b.call('Emulation.setTouchEmulationEnabled', { enabled: size.touch, ...(size.touch ? { maxTouchPoints: 5 } : {}) });
    await b.call('Page.navigate', { url: base + '/index.html' });
    await sleep(400);
    await b.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} return null; });
    await b.call('Page.navigate', { url: base + '/index.html' });
    await until(() => b.evaluate(() => {
      const e = [...document.querySelectorAll('button')].find(x => /^continue without it/i.test(x.textContent.trim()));
      if (e) e.click();
      return !!document.querySelector('.app .main');
    }), 10000);
    await sleep(300);
    // Each card as its first frame has it, and any change of its height or its context after.
    await b.evaluate(() => {
      const seen = window.__firsts = {};
      const look = () => {
        for (const c of document.querySelectorAll('.foryou-card')) {
          const k = (c.querySelector('h3') || {}).textContent, now = `${c.querySelectorAll('.foryou-plain').length}/${c.offsetHeight}`;
          if (!seen[k]) seen[k] = [now]; else if (seen[k][seen[k].length - 1] !== now) seen[k].push(now);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
      location.hash = '#/queue'; return null;
    });
    await until(() => b.evaluate(() => document.querySelectorAll('.foryou-card').length >= 4), 8000);
    await sleep(300);
  }
  async function step(name, fn) {
    try { await fn(); } catch (e) { is(`${name}: ran to the end`, 'yes', String((e && e.message) || e).slice(0, 160)); }
  }

  const CARD = 'Turn off the old v1 API routes';
  const Q1 = 'Should the cache fix ship before the release';
  const Q2 = 'Keep the old --legacy flag';
  const Q3 = 'Which store should billing-svc use';
  const ABOUT1 = 'The cache fix stops acme-web from showing stale prices. Shipping it now runs the release check again; waiting leaves the stale prices until the next release.';
  const sizes = [['phone', { w: 390, h: 844, touch: true }], ['desk', { w: 1280, h: 800, touch: false }]];
  for (const [at, size] of sizes) {
    await step(`${at} · the list`, async () => {
      await fresh(size);
      const c = await cards();
      is(`${at} · every item for the person is a card: four questions and a request held for them`, 5, c.length);
      is(`${at} · ...each with an Explain button`, 5, c.filter(x => x.explain).length);
      const q1 = c.find(x => x.text.includes(Q1)) || {};
      is(`${at} · a numbered question says which it is`, true, /question 1/.test(q1.head || ''));
      is(`${at} · ...and carries its options`, ['a) ship it now, in this release', 'b) hold it for the next release'], q1.options || []);
      is(`${at} · a question asked in the chat says what it is about under it, and its options stay a list, not buttons`, `${ABOUT1}|`, `${q1.plain || ''}|${(q1.choices || []).join(',')}`);
      is(`${at} · an item nobody said anything about has no box for it, empty or not`, '0,0', [Q2, 'merge the kpi-report PR'].map(q => (c.find(x => x.text.includes(q)) || {}).abouts).join(','));
      const firsts = await b.evaluate(() => Object.values(window.__firsts));
      is(`${at} · the context is in each card's first frame, and no card changes height after it`, '5 cards, 3 with it, 0 changed',
         `${firsts.length} cards, ${firsts.filter(f => f[0].startsWith('1/')).length} with it, ${firsts.filter(f => f.length > 1).length} changed`);
      const short = await about('.foryou-plain', Q1), long = await about('.foryou-plain', Q3);
      is(`${at} · a short context is whole on the card`, 'whole', short ? (short.cut ? 'cut' : 'whole') : 'none');
      if (at === 'phone') is('phone · a long one is cut there, to six lines', 'cut 6', long ? `${long.cut ? 'cut' : 'whole'} ${long.lines}` : 'none');
      await shot(`${at}-for-you`);
      await shot(`${at}-card-short`, Q1);
      await shot(`${at}-card-long`, Q3);
    });
    await step(`${at} · the Reply window`, async () => {
      const LONG = (await about('.foryou-plain', Q3) || {}).text || '';
      for (const [q, name, parts, text] of [[Q1, 'short', 'question,about,hint,field', ABOUT1], [Q3, 'long', 'question,about,hint,field', LONG], [Q2, 'none', 'question,hint,field', '']]) {
        is(`${at} · Reply on an item with ${name === 'none' ? 'no' : `a ${name}`} context`, true, await tap('.foryou-actions button', 'Reply', q));
        await until(sheet, 3000);
        is(`${at} · ...the window has the question, ${text ? 'what it is about, then' : 'then'} the hint and the box`, parts, (await windowParts()).join(','));
        const w = await about('.scrim .foryou-plain');
        is(`${at} · ...${text ? 'and all of it, cut nowhere' : 'and no empty box'}`, text ? `whole ${text.length}` : 'none', w ? `${w.cut || w.over ? 'cut' : 'whole'} ${w.text === text ? text.length : w.text}` : 'none');
        await b.evaluate(() => Promise.all((document.querySelector('.scrim > .modal')?.getAnimations({ subtree: true }) || []).map(a => a.finished.catch(() => {}))).then(() => true));
        await shot(`${at}-reply-${name}`);
        await tap('.scrim .modal .x');
        await until(async () => !(await sheet()), 3000);
      }
    });
    await step(`${at} · a decision card`, async () => {
      const k = (await cards()).find(x => x.text.includes(CARD)) || {};
      is(`${at} · a decision card carries its plain-words explanation on the card`, true, /^acme-api still answers on its old v1 routes\. .*made twice\.$/.test(k.plain || ''));
      is(`${at} · ...its options are buttons, the recommended one primary and labelled`, ['a) turn them off this Friday [primary] [Recommended]', 'b) wait a month'], k.choices || []);
      is(`${at} · ...which is the card's one primary: Explain is there, and plain`, '1 true', `${k.primaries} ${!!k.explain}`);
      await shot(`${at}-decision-card`, CARD);
      const before = (await audit()).length;
      is(`${at} · one tap on an option`, true, await tap('.foryou-choices button', 'b)', CARD));
      const left = await until(async () => { const c = await cards(); return c.length === 4 ? c : null; }, 7000);
      is(`${at} · ...and the card leaves the list, the others staying`, '4 false', left ? `${left.length} ${left.some(x => x.text.includes(CARD))}` : 'still 5');
      const all = await audit();
      const made = all.slice(0, all.length - before).reverse().map(r => r.tool === 'fleet_send'
        ? `send ${r.args.project}/${r.args.session}: ${r.args.prompt}` : `${r.tool} ${r.args.verb} ${r.args.id} ${r.args.option || ''}`.trim());
      is(`${at} · ...having told the session first, quoting the item, then marked the ledger with that option`,
         ['send acme-api/master: Re your ledger item 21: "Turn off the old v1 API routes this Friday, or wait a month?"\n\nb) wait a month',
          'fleet_ledger answer 21 b'], made);
    });
    await step(`${at} · explain`, async () => {
      const before = (await audit()).length;
      is(`${at} · Explain was tapped`, true, await tap('.foryou-actions button', 'Explain', Q1));
      const s = await until(sheet, 3000);
      is(`${at} · it opens over the list`, true, !!s);
      const asked = (await audit()).slice(0, (await audit()).length - before).filter(r => r.tool === 'fleet_ledger');
      is(`${at} · ...having sent ONE explain request, for that item of that session`, '[{"project":"acme-web","session":"master","verb":"explain","id":"12"}]',
         JSON.stringify(asked.map(r => r.args)));
      is(`${at} · ...and while the session has not answered, it says it asked`, true, /^Asked master to explain it/.test((s && s.status) || ''));
      // Where it stands once it has arrived. A phone's sheet rises its own height (ui.css sheet-up,
      // --t-slide), so read on its first frame it is a sheet's height below the bottom edge.
      await b.evaluate(() => Promise.all((document.querySelector('.scrim > .modal')?.getAnimations() || [])
        .map(a => a.finished.catch(() => {}))).then(() => true));
      const g = await sheet();
      if (at === 'phone') {
        is('phone · it is a sheet: full width, anchored to the bottom', true, !!g && g.sheet && g.left === 0 && g.right === g.vw && Math.abs(g.bottom - g.vh) <= 1);
      } else {
        is('desk · it is a dialog: centred, not full width, not on the bottom edge', true, !!g && g.left > 40 && g.vw - g.right > 40 && g.vh - g.bottom > 20);
      }
      const got = await until(async () => { const x = await sheet(); return x && x.text ? x : null; }, 8000);
      is(`${at} · the explanation arrives in it`, true, /My recommendation: a\./.test((got && got.text) || ''));
      is(`${at} · ...with the item's options beside it`, ['a) ship it now, in this release', 'b) hold it for the next release'], (got && got.options) || []);
      is(`${at} · ...and never inline in the list`, false, (await cards()).some(x => /My recommendation/.test(x.text)));
      await shot(`${at}-explain-sheet`);
    });
    await step(`${at} · answer from the sheet`, async () => {
      const before = (await audit()).length;
      is(`${at} · an option was tapped`, true, await tap('.explain-options button', 'b)'));
      const gone = await until(async () => !(await sheet()), 4000);
      is(`${at} · choosing one closes the sheet`, true, !!gone);
      const all = await audit();
      const made = all.slice(0, all.length - before).reverse().map(r => r.tool === 'fleet_send'
        ? `send ${r.args.project}/${r.args.session}: ${r.args.prompt}` : `${r.tool} ${r.args.verb} ${r.args.id} ${r.args.option || ''}`.trim());
      is(`${at} · ...the session is told, quoting the item, then the ledger marks it answered with that option`,
         ['send acme-web/master: Re your ledger item 12: "Should the cache fix ship before the release, or wait for the next one?"\n\nb) hold it for the next release',
          'fleet_ledger answer 12 b'], made);
      const left = await until(async () => { const c = await cards(); return c.length === 3 ? c : null; }, 7000);
      is(`${at} · ...and it leaves the list, the others staying`, false, !left || left.some(x => x.text.includes(Q1)));
    });
    await step(`${at} · a busy session`, async () => {
      // the last answer's "Answered" toast first goes, or the shot shows it over this sheet
      await until(() => b.evaluate(() => !document.querySelector('.toasts .toast')), 6000);
      is(`${at} · Explain on an item whose session is mid-turn`, true, await tap('.foryou-actions button', 'Explain', Q3));
      const s = await until(async () => { const x = await sheet(); return x && /busy/.test(x.status) ? x : null; }, 4000);
      is(`${at} · the sheet says the session is busy and the request waits, interrupting nothing`, true,
         /master is busy, so the request waits for its current turn to end and nothing is interrupted/.test((s && s.status) || ''));
      is(`${at} · ...and the options are there to answer without waiting`, ['a) sqlite, a file beside the service', 'b) postgres, the database it already has'], (s && s.options) || []);
      if (at === 'phone') await shot('phone-explain-busy');
    });
  }
} catch (e) {
  is('explain-check ran to the end', 'yes', String((e && e.stack) || e).split('\n')[0].slice(0, 200));
} finally {
  try { if (b) await b.close(); } catch {}
  try { if (srv) await srv.close(); } catch {}
}
done(0);
