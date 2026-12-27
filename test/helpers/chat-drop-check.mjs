#!/usr/bin/env node
// test/helpers/chat-drop-check.mjs — the whole chat takes a dropped file, and a picture that fails
// says why. web/ui in fixture mode, in a real browser.
//
//     node test/helpers/chat-drop-check.mjs [web-dir]            one "name <US> want <US> got" row per check
//     CHAT_DROP_SHOTS=<dir> node test/helpers/chat-drop-check.mjs   ...and a screenshot of each surface there
//
// Reported: a photo dropped on a ghost's chat went red with a broken preview and no reason (the
// server answered 501 for a HEIC it had no converter for, and Chrome cannot draw HEIC either), and
// only the composer took the drop. The upload is the fixture's stand-in (api.js gf.fixture.attach;
// gf.fixture.attachFail makes it answer a status).
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const SHOTS = process.env.CHAT_DROP_SHOTS || '';
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
let b = null, srv = null;
const errors = [];
const until = async (fn, ...a) => {
  for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); }
  return null;
};
const size = (w, h) => b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 600 });
const shot = async (name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const go = async (hash, sel) => {
  await b.evaluate((h) => { location.hash = h; }, hash);
  await until((s) => !!document.querySelector(s), sel);
  await sleep(700);
};
const setLang = async (l) => { await b.evaluate((x) => { localStorage.setItem('gfw.lang', x); }, l); };

// A drag as the browser fires it, at an element: enter, over, and (optionally) drop. `kind` is what
// the drag carries.
const fire = (sel, type, kind = 'files', relatedSel = null) => b.evaluate((sel, type, kind, rel) => {
  const el = document.querySelector(sel);
  const dt = new DataTransfer();
  if (kind === 'files') {
    const c = document.createElement('canvas'); c.width = c.height = 8;
    dt.items.add(new File([new Uint8Array(8)], 'one.png', { type: 'image/png' }));
  } else dt.setData('text/plain', 'just words');
  const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, relatedTarget: rel ? document.querySelector(rel) : null });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}, sel, type, kind, relatedSel);
const veil = () => b.evaluate(() => { const r = document.querySelector('[data-dropping]'); return r ? (r.dataset.dropText || '') : ''; });
const tiles = () => b.evaluate(() => [...document.querySelectorAll('.composer .att')].map(a => a.className.replace(/\s+/g, ' ')).join(' | '));
const clearTiles = async () => { await b.evaluate(() => [...document.querySelectorAll('.composer .att-x')].forEach(x => x.click())); await sleep(150); };
// A file the browser cannot decode, named as the iPhone names it (HEIC magic in the bytes).
const pick = (type, name) => b.evaluate((type, name) => {
  const bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]);
  const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type }));
  const i = document.querySelector('.composer input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true }));
}, type, name);

try {
  srv = await serveDir(WEB);
  b = await wholeApp(launch({ width: 1280, height: 800, scale: 2, mobile: false }));
  b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
  await b.call('Page.navigate', { url: srv.base + '/' });
  await until(() => [...document.querySelectorAll('.auth-card button')].some(x => /without it/i.test(x.textContent)));
  await b.evaluate(() => [...document.querySelectorAll('.auth-card button')].find(x => /without it/i.test(x.textContent))?.click());
  await until(() => !!document.querySelector('.app'));
  await b.evaluate(() => { localStorage.setItem('gf.fixture.attach', '/home/you/.claude/fleet/attach/demo'); localStorage.removeItem('gf.fixture.attachFail'); localStorage.removeItem('gfw.drafts'); });

  // ── 1. the whole chat takes the drop ───────────────────────────────────────────────────────
  await size(1280, 800);
  await go('#/p/acme-api/s/docs-pass', '.composer textarea');
  await until(() => !!document.querySelector('.chat .msg'));
  const before = await b.evaluate(() => { const c = document.querySelector('.chat').getBoundingClientRect(); const m = document.querySelector('.main').scrollHeight; return `${Math.round(c.height)} ${m}`; });
  await fire('.chat .msg .bubble', 'dragenter');
  is('a Files drag over a message shows the overlay, in words', en['sess.dropOver'], await veil());
  is('...and moves nothing (the list and the page keep their height)', before, await b.evaluate(() => { const c = document.querySelector('.chat').getBoundingClientRect(); const m = document.querySelector('.main').scrollHeight; return `${Math.round(c.height)} ${m}`; }));
  await shot('en-1280-session-overlay');
  await fire('.chat .msg .bubble', 'dragleave');
  is('leaving it takes the overlay away', '', await veil());
  // No flicker: the pointer crosses from the bubble to the list to the composer; every child fires a leave.
  await fire('.chat .msg .bubble', 'dragenter');
  await fire('.chat', 'dragenter'); await fire('.chat .msg .bubble', 'dragleave');
  is('crossing from a child to its parent keeps the overlay up (enter/leave are counted)', en['sess.dropOver'], await veil());
  await fire('.composer textarea', 'dragenter'); await fire('.chat', 'dragleave');
  is('...and on into the composer', en['sess.dropOver'], await veil());
  await fire('.composer textarea', 'dragleave');
  is('...and goes only when the last leave comes', '', await veil());
  await fire('.chat .msg .bubble', 'dragenter', 'text');
  is('a text drag shows no overlay', '', await veil());
  const over = await fire('.chat', 'dragover', 'files');
  is('a Files drag over the message list is accepted', true, over);
  await fire('.chat .msg .bubble', 'drop', 'files');
  await until(() => !document.querySelector('.composer .att-up') && !!document.querySelector('.composer .att'));
  is('a Files drop on the message list attaches (a tile, uploaded)', 'att att-ok', (await tiles()).replace(/\s*\|.*/, '').replace(/^(att att-ok).*/, '$1'));
  is('...and the overlay is gone after the drop', '', await veil());
  await clearTiles();
  await fire('.sess-head', 'drop', 'files');
  await until(() => !!document.querySelector('.composer .att'));
  is('a drop on the header attaches too', true, (await tiles()).startsWith('att'));
  await clearTiles();
  is('a Files drop outside the chat is default-prevented (the browser does not open the file)', true, await fire('.sidebar, nav, .app', 'drop', 'files'));
  is('...a text drop there is left alone', false, await fire('.app', 'drop', 'text'));

  // ── 2. a picture the browser cannot draw is the file tile; a refusal says why ──────────────
  await b.evaluate(() => localStorage.setItem('gf.fixture.attachFail', '501'));
  await pick('image/heic', 'IMG_0412.heic');
  await until(() => !!document.querySelector('.composer .att-err'));
  await sleep(300);
  is('an undecodable picture draws as the file tile, with its name, not a broken image', 'IMG_0412.heic|0', await b.evaluate(() => {
    const a = document.querySelector('.composer .att-err'); return `${a.querySelector('.att-name')?.textContent}|${a.querySelectorAll('img').length}`; }));
  is('a 501 shows the plain HEIC sentence in a toast', en['sess.up.heic'], await b.evaluate(() => [...document.querySelectorAll('.toast, .toasts > *')].map(x => x.textContent.trim()).find(x => /HEIC/.test(x)) || 'no toast'));
  await b.evaluate(() => document.querySelector('.composer .att-why').click());
  await until(() => !!document.querySelector('.modal'));
  await sleep(500);
  is('the failed tile opens its reason in a dialog at 1280', 'dialog|centred', await b.evaluate(() => {
    const m = document.querySelector('.modal'); const r = m.getBoundingClientRect();
    return `${m.getAttribute('role')}|${r.bottom < innerHeight - 20 ? 'centred' : 'docked'}`; }));
  is('...saying the same sentence, and offering Remove and Try again', `${en['sess.up.heic']}|${en['sess.up.remove']},${en['sess.up.retry']}`,
    await b.evaluate(() => `${document.querySelector('.modal .modal-body p:last-child').textContent}|${[...document.querySelectorAll('.modal footer button')].map(x => x.textContent.trim())}`));
  await shot('en-1280-failed-heic-modal');
  await b.evaluate(() => localStorage.setItem('gf.fixture.attachFail', '0'));
  await b.evaluate((w) => [...document.querySelectorAll('.modal footer button')].find(x => x.textContent.trim() === w).click(), en['sess.up.retry']);
  await until(() => !!document.querySelector('.composer .att-ok'));
  is('Try again uploads the same file', true, !!(await b.evaluate(() => document.querySelector('.composer .att-ok'))));
  await clearTiles();
  for (const [status, key] of [[413, 'sess.up.big'], [415, 'sess.up.type'], [500, 'sess.up.other']]) {
    await b.evaluate((s) => localStorage.setItem('gf.fixture.attachFail', s), String(status));
    await pick('image/heic', 'x.heic');
    await until(() => !!document.querySelector('.composer .att-err'));
    is(`a ${status} says ${key}, never the server's words`, en[key].replace('{n}', '6'), await b.evaluate(() => document.querySelector('.composer .att-why').getAttribute('aria-label').replace(/^[^:]*: /, '')));
    await clearTiles();
  }
  is('every sentence is in Spanish too, with «agregar» never «añadir»', true, Object.keys(es).filter(k => k.startsWith('sess.up.')).every(k => !/añad/i.test(es[k]) && es[k] !== en[k]));

  // ── 3. Spanish, and the ghost's chat ───────────────────────────────────────────────────────
  await setLang('es');
  await b.call('Page.reload');
  await until(() => [...document.querySelectorAll('.auth-card button')].some(x => /without it|sin eso/i.test(x.textContent)));
  await b.evaluate(() => [...document.querySelectorAll('.auth-card button')].find(x => /without it|sin eso/i.test(x.textContent))?.click());
  await until(() => !!document.querySelector('.app'));
  await go('#/ghosts/steady-heron', '.ghost-chat .composer textarea');
  await fire('.ghost-chat .ghost-head', 'dragenter');
  is('over a ghost chat\'s HEADER the overlay shows, in Spanish', es['sess.dropOver'], await veil());
  await shot('es-1280-ghost-overlay');
  await fire('.ghost-chat .ghost-head', 'dragleave');
  await fire('.ghost-chat .ghost-head', 'drop', 'files');
  await until(() => !!document.querySelector('.composer .att'));
  is('a drop on a ghost chat\'s header attaches', true, (await tiles()).startsWith('att'));
  await clearTiles();
  await go('#/p/acme-api/s/docs-pass', '.composer textarea');
  await fire('.chat .msg .bubble', 'dragenter');
  await shot('es-1280-session-overlay');
  await fire('.chat .msg .bubble', 'dragleave');
  await b.evaluate(() => localStorage.setItem('gf.fixture.attachFail', '501'));
  await pick('image/heic', 'IMG_0412.heic');
  await until(() => !!document.querySelector('.composer .att-err'));
  await b.evaluate(() => document.querySelector('.composer .att-why').click());
  await until(() => !!document.querySelector('.modal')); await sleep(500);
  await shot('es-1280-failed-heic-modal');
  await b.evaluate(() => document.querySelector('.modal .x').click()); await sleep(400);
  await clearTiles();
  await go('#/ghosts/steady-heron', '.ghost-chat .composer textarea');
  await pick('image/heic', 'IMG_0412.heic');
  await until(() => !!document.querySelector('.composer .att-err'));
  await b.evaluate(() => document.querySelector('.composer .att-why').click());
  await until(() => !!document.querySelector('.modal')); await sleep(500);
  await shot('es-1280-ghost-failed-heic-modal');
  await b.evaluate(() => document.querySelector('.modal .x').click()); await sleep(400);
  await clearTiles();

  // ── 4. a phone: the sheet ──────────────────────────────────────────────────────────────────
  await size(390, 844);
  await sleep(8000);   // the toasts of the rows above have gone: the shot is of the sheet alone
  await go('#/p/acme-api/s/docs-pass', '.composer textarea');
  await pick('image/heic', 'IMG_0412.heic');
  await until(() => !!document.querySelector('.composer .att-err'));
  await shot('es-390-failed-tile');
  await b.evaluate(() => document.querySelector('.composer .att-why').click());
  await until(() => !!document.querySelector('.modal.sheet')); await sleep(600);
  is('the failed tile opens a bottom sheet at 390', 'docked|390', await b.evaluate(() => {
    const r = document.querySelector('.modal.sheet').getBoundingClientRect();
    return `${Math.abs(r.bottom - innerHeight) < 2 ? 'docked' : 'floating'}|${Math.round(r.width)}`; }));
  is('...with its Spanish sentence', es['sess.up.heic'], await b.evaluate(() => document.querySelector('.modal .modal-body p:last-child').textContent));
  await shot('es-390-failed-sheet');
  is('no page error', '', errors.join(' | '));
} catch (e) {
  is('chat-drop-check ran to the end', '', String((e && e.stack) || e).split('\n').slice(0, 2).join(' '));
} finally {
  try { await b?.close(); } catch {}
  try { srv?.close(); } catch {}
}
console.log(rows.join('\n'));
process.exit(0);
