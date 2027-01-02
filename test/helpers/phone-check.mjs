#!/usr/bin/env node
// test/helpers/phone-check.mjs — the phone app in a real browser: web/ui's screens behind the
// passkey lock, at a phone's width and a narrower one.
//
//     node test/helpers/phone-check.mjs [web-dir]          fixture mode, every screen
//     node test/helpers/phone-check.mjs --served <base>    the lock, against a running fleet-serve
//     node test/helpers/phone-check.mjs --fit-only [web-dir]  a phone's screen holding still (phone-fit.mjs)
//     node test/helpers/phone-check.mjs --send-only [web-dir] a send from up a conversation is seen (send-scroll.mjs)
//     node test/helpers/phone-check.mjs --reloads-only [web-dir] a reload that does not open says so (reloads-check.mjs)
//
// One "name <US> want <US> got" row per check; test/run.sh does the comparing. `web-dir`
// defaults to this checkout's web/; a copy with one thing broken in it is how each row was
// watched going red.
//
// WHAT IT MEASURES, and why each is here rather than in pwa-check.mjs:
//   - THE LOCK decides what it offers from the probe, and the bypass must never be offered on a
//     page served BY the daemon (the --served mode, against the suite's own fleet-serve).
//   - EVERY SCREEN DRAWS, with no page error, no native <select> (web/ui's own pickers only: a
//     native one is iOS's wheel, a second design inside the first) and no sideways scroll at 390
//     and at 320 — the page never moves sideways, and wide content scrolls inside its own box.
//   - THE DRAWER holds the projects, under a heading per profile and per paired machine.
//   - THE LEAD is offered no stop, rename or pause, and this server's refused verbs (label,
//     schedule) are not offered at all.
//   - A POLL DOES NOT TAKE THE KEYBOARD AWAY: the composer keeps its node, its focus and its
//     text across the 5 s refresh. The old client rebuilt the page on a timer and closed the
//     keyboard on people mid-sentence; Preact keeps the node, and this is the measurement.
//   - THE KEYBOARD GEOMETRY (web/ui/viewport.js) against a visual viewport this file shrinks
//     itself: headless Chrome has no on-screen keyboard, so a stand-in object takes the
//     platform's place before any module runs, and the CSS half is pinned in pwa-check.mjs.
//   - THE OWNER'S MUSIC: nothing on the way through the screens claims the audio session. The
//     old client paused whatever the phone was playing on the first touch; the audio APIs are
//     stubbed and every call recorded.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import { stackChecks } from './stacks-check.mjs';
import { realStackChecks } from './stacks-real-check.mjs';
import { requestArrivals } from './request-arrival.mjs';
import { requestTyping } from './request-typing.mjs';
import { phoneFit } from './phone-fit.mjs';
import { sendScroll } from './send-scroll.mjs';
import { chatSend } from './chat-send.mjs';
import { chatAttach } from './chat-attach.mjs';
import { voiceNote } from './voice-note.mjs';
import { reloads } from './reloads.mjs';
import { reloadsCheck } from './reloads-check.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');   // the words table's own text, as a pattern

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const argv = process.argv.slice(2);
const served = argv[0] === '--served' ? argv[1] : '';
const arrivalOnly = argv[0] === '--arrival-only';
const typingOnly = argv[0] === '--typing-only';
// Its own run, because it turns touch emulation on and every row of the main run was measured
// with a mouse: `(pointer: coarse)` moves more than the fields it is there for.
const fitOnly = argv[0] === '--fit-only';
const sendOnly = argv[0] === '--send-only';
const chatOnly = argv[0] === '--chat-only';
const attachOnly = argv[0] === '--attach-only';
const reloadsOnly = argv[0] === '--reloads-only';
const WEB = path.resolve((arrivalOnly || typingOnly || fitOnly || sendOnly || chatOnly || attachOnly || reloadsOnly ? argv[1] : !served && argv[0]) || path.join(ROOT, 'web'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

// Installed before any of the page's own code, in every document: a visual viewport this file
// can shrink, and a recorder on every API that claims the audio session.
const STUBS = `(() => {
  const vv = new EventTarget(); let H = null, T = 0;
  Object.defineProperties(vv, {
    height: { get: () => (H == null ? innerHeight : H) }, width: { get: () => innerWidth },
    offsetTop: { get: () => T }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 },
    pageTop: { get: () => T }, pageLeft: { get: () => 0 } });
  try { Object.defineProperty(window, 'visualViewport', { get: () => vv, configurable: true }); } catch {}
  window.__vv = (h, top = 0) => { H = h; T = top; vv.dispatchEvent(new Event('resize')); };
  const log = window.__audio = [];
  const note = (what) => log.push(what);
  for (const k of ['AudioContext', 'webkitAudioContext']) {
    const C = window[k]; if (!C) continue;
    window[k] = function (...a) { note(k); return new C(...a); }; window[k].prototype = C.prototype;
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { note('play'); return play.call(this); };
  // A voice and an ear this file controls: every utterance is written down and held until the test
  // ends it (__finish), and the recogniser hears whatever __heard holds, after 400 ms, or nothing.
  window.__said = []; window.__cancels = 0; window.__rec = { starts: 0, aborts: 0 }; window.__heard = '';
  let curU = null;
  // \`speaking\` as a real one reports it — true while an utterance is held — since the client now
  // cancels only a voice that is speaking (web/ui/voice.js stopSpeaking).
  const fake = { get speaking() { return !!curU; }, pending: false, getVoices: () => [], cancel: () => { window.__cancels++; curU = null; },
    speak: (u) => { note('speak'); window.__said.push(u.text); curU = u; } };
  try { Object.defineProperty(window, 'speechSynthesis', { get: () => fake, configurable: true }); } catch {}
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  window.__finish = () => { const u = curU; curU = null; if (u && u.onend) u.onend(); };
  window.SpeechRecognition = window.webkitSpeechRecognition = function () {
    const r = this; let dead = false;
    r.start = () => { window.__rec.starts++; setTimeout(() => {
      if (dead) return;
      if (window.__heard) r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: window.__heard }], { isFinal: true })] });
      setTimeout(() => { if (!dead) r.onend(); }, 30);
    }, 400); };
    r.stop = () => {}; r.abort = () => { dead = true; window.__rec.aborts++; };
  };
  try { const md = navigator.mediaDevices; if (md) { const g = md.getUserMedia.bind(md); md.getUserMedia = (c) => { note('getUserMedia'); return g(c); }; } } catch {}
  try { if (navigator.audioSession) { const a = navigator.audioSession; Object.defineProperty(a, 'type', { set: (v) => note('audioSession=' + v), get: () => 'auto' }); } } catch {}
})();`;

const errors = [];
let b = null, srv = null, loads = null;
async function open(w, h) {
  // A microphone the browser itself has (Chrome's fake device: a beep, granted without a prompt):
  // voice-note.mjs holds the mic as a page's first touch with it, the one path where getUserMedia
  // is the browser's and not a stand-in made in the page.
  b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }));
  b.onEvent((m, p) => {
    if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]);
  });
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: STUBS });
  // The words table's own text, for the checks that run inside the page (a regexp source / a label).
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__W = ${JSON.stringify({ bypass: esc(en['lock.bypass']), esBypass: es['lock.bypass'] })};` });
}
// `page()` is the tab asked, and `s` how long for: the run's own, and 15 s, but for the rows that
// watch a wait run out (reloads-check.mjs).
//   A PAGE THAT IS BEING FETCHED ANSWERS NOTHING: Chrome holds every evaluate until the new document
// arrives, each for the call's whole minute, so a load that never came was 150 of those, over two
// hours. One ask with no answer for as long as the whole wait is the end of the wait.
const waits = (page, s = 15) => {
  const until = async (fn, ...a) => {
    for (let i = 0; i < s * 10; i++) {
      let late;
      const v = await Promise.race([page().evaluate(fn, ...a).catch(() => null), new Promise(r => { late = setTimeout(r, s * 1000, until); })]);
      clearTimeout(late);
      if (v === until) return null;
      if (v) return v;
      await sleep(100);
    }
    return null;
  };
  // A WAIT THAT MUST COME TRUE, SAYING WHAT IT WAITED FOR. `until` answers null on a timeout, and a
  // caller that goes on reads the page as if the wait had been met: after a reload that drew no top
  // bar in time, the row measuring the bar died on `null.querySelector` — a TypeError about an
  // element, 418 of 590 rows in, that named neither the wait nor the reload. Where the next line
  // needs what was waited for, wait with this.
  const mustUntil = async (what, fn, ...a) => {
    const v = await until(fn, ...a);
    if (!v) throw new Error(`waited ${s} s for ${what}, and it never came`);
    return v;
  };
  return { until, mustUntil };
};
const { until, mustUntil } = waits(() => b);
// The lock's way past it, in either language, by the words table.
const BYPASS = `${esc(en['lock.bypass'])}|${esc(es['lock.bypass'])}`;
const texts = (sel) => b.evaluate((s) => [...document.querySelectorAll(s)].map(x => x.textContent.trim()), sel);
const clickText = (sel, re) => b.evaluate((s, r) => {
  const x = [...document.querySelectorAll(s)].find(n => new RegExp(r, 'i').test(n.textContent));
  if (x) x.click(); return !!x;
}, sel, re);

try {
  if (served) {
    // ── against a running fleet-serve: the lock offers enrolment, never the way past it ──
    await open(390, 844);
    await b.call('Page.navigate', { url: served.replace(/\/$/, '') + '/' });
    const card = await until(() => !!document.querySelector('.auth-card .stack'));
    is('the lock is drawn once the probe answers', true, !!card);
    const notes = (await texts('.gate-notes p')).join(' | ');
    is('...naming the server it found', true, notes.includes(served.replace(/\/$/, '')));
    is('...and nothing else on that line: not the status, not why', served.replace(/\/$/, ''), (await texts('.gate-notes .gate-origin')).join(' | '));
    is('...and not claiming demo data', false, /Demo data/.test(notes));
    const btns = (await texts('.auth-card button')).join(' | ');
    is('it does NOT offer the fixture bypass', false, new RegExp(esc(en['lock.bypass']), 'i').test(btns));
    is('...nor "look again", which is for fixtures', false, new RegExp(esc(en['lock.lookAgain'])).test(btns));
    const passkeys = await b.evaluate(() => typeof PublicKeyCredential !== 'undefined');
    if (passkeys) {
      is('it offers to enrol, with the code field', true, !!(await until(() => !!document.querySelector('.auth-card input[autocomplete="one-time-code"]'))));
      is('...and not a bare "register a passkey"', false, new RegExp(esc(en['lock.register'])).test(btns));
      is('...saying what the window is', true, !!(await until(() => /one-time code/i.test(document.querySelector('.auth-card .stack p')?.textContent || ''))));
    }
    is('no page error', '', errors.join(' | '));
  } else {
    srv = await serveDir(WEB);
    await open(390, 844);
    loads = reloads(b, { mustUntil, button: BYPASS });
    await b.call('Page.navigate', { url: srv.base + '/' });

    if (arrivalOnly || typingOnly || fitOnly || sendOnly || chatOnly || attachOnly || reloadsOnly) {
      await until(() => [...document.querySelectorAll('.auth-card button')].some(x => new RegExp(__W.bypass, 'i').test(x.textContent)));
      await clickText('.auth-card button', esc(en['lock.bypass']));
      if (fitOnly) {
        await until(() => !!document.querySelector('.app'));
        await phoneFit({ b, is, shots: process.env.PHONE_FIT_SHOTS || '' });
        is('no page error, anywhere on the way', '', errors.join(' | '));
      } else if (sendOnly) {
        await until(() => !!document.querySelector('.app'));
        await sendScroll({ b, is, shots: process.env.SEND_SCROLL_SHOTS || '' });
        is('no page error, anywhere on the way', '', errors.join(' | '));
      } else if (chatOnly) {
        await until(() => !!document.querySelector('.app'));
        await chatSend({ b, is });
        await voiceNote({ b, is, loads });
        is('no page error, anywhere on the way', '', errors.join(' | '));
      } else if (attachOnly) {
        await until(() => !!document.querySelector('.app'));
        await chatAttach({ b, is, loads });
        is('no page error, anywhere on the way', '', errors.join(' | '));
      } else if (reloadsOnly) await reloadsCheck({ b, is, waits, button: BYPASS, base: srv.base });
      else if (typingOnly) await requestTyping({ b, is, shots: process.env.REQUEST_TYPING_SHOTS || '' });
      else await requestArrivals({ b, is, shots: process.env.REQUEST_SHOTS || '', go: async () => {
        await b.evaluate(() => { location.hash = '#/p/acme-api/s/api-fix'; });
        await until(() => !!document.querySelector('.composer'));
      } });
    } else {
    // ── the lock, in fixture mode ──────────────────────────────────────────────
    is('the lock is drawn', true, !!(await until(() => !!document.querySelector('.auth-card'))));
    const bypass = await until(() => [...document.querySelectorAll('.auth-card button')].some(x => new RegExp(__W.bypass, 'i').test(x.textContent)));
    is('...and once the probe answers, demo data offers the way past it', true, !!bypass);
    const lockBtns = (await texts('.auth-card button')).join(' | ');
    is('...and to look for the server again', true, new RegExp(esc(en['lock.lookAgain'])).test(lockBtns));
    is('...and says the data is not real', true, (await texts('.gate-notes p')).some(x => /Demo data/.test(x)));
    is('...and asks for no enrolment code', 0, await b.evaluate(() => document.querySelectorAll('.auth-card input[autocomplete="one-time-code"]').length));
    // The product's name, as the team app draws it: lowercase, in the pixel face.
    const brand = await b.evaluate(() => { const n = document.querySelector('.auth-card .brand b'); return n ? { t: n.textContent, f: getComputedStyle(n).fontFamily } : null; });
    is('the name is ghostfleet, lowercase', 'ghostfleet', brand?.t);
    is('...in the pixel face', true, /Silkscreen/i.test(brand?.f || ''));
    is('...which is loaded, not a fallback', true, await b.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px Silkscreen'); }));
    // "Which server?" opens the connection picker on the lock itself — web/ui's, not a native one.
    await clickText('.auth-card .link-btn', en['lock.where'].replace(/\?$/, ''));
    is('the lock can say which server', true, !!(await until(() => !!document.querySelector('.auth-card [role=combobox]'))));
    is('...with no native <select> on the lock', 0, await b.evaluate(() => document.querySelectorAll('select').length));
    // The language toggle redraws the lock in Spanish, and back.
    await clickText('.auth-card .lang-toggle button', '^es$');
    is('the lock speaks Spanish', true, !!(await until(() => [...document.querySelectorAll('.auth-card button')].some(x => x.textContent.trim() === __W.esBypass))));
    await clickText('.auth-card .lang-toggle button', '^en$');
    await until(() => [...document.querySelectorAll('.auth-card button')].some(x => new RegExp(__W.bypass, 'i').test(x.textContent)));

    const histBefore = await b.evaluate(() => history.length);
    await clickText('.auth-card button', esc(en['lock.bypass']));
    is('past the lock is the app', true, !!(await until(() => !!document.querySelector('.app'))));
    // A login lands on the main page, and REPLACES the entry: one pushed while the lock was what
    // was painted is previewed AS the lock by iOS's back swipe.
    is('...on the main page', '#/', await b.evaluate(() => location.hash));
    is('...without an entry for the back swipe to show the lock', histBefore, await b.evaluate(() => history.length));
    is('demo data says so across the top', true, !!(await until(() => /Demo data/.test(document.querySelector('.demo-bar')?.textContent || ''))));

    // ── every screen, at two widths ───────────────────────────────────────────
    const STACK = JSON.stringify([{ project: 'acme-api', session: 'api-fix' }, { project: 'acme-api', session: 'docs-pass' }]);
    const ROUTES = [['home', '#/'], ['map', '#/map'], ['project', '#/p/acme-api'], ['lead session', '#/p/acme-api/s/master'],
      ['session', '#/p/acme-api/s/api-fix'], ['pane', '#/p/acme-api/s/api-fix', 'Screen'], ['settings', '#/settings'], ['activity', '#/activity'],
      ['queue', '#/queue'], ['status', '#/status'], ['where the status comes from', '#/status/sources'], ['held', '#/held'], ['reviews', '#/reviews'], ['one review', '#/reviews/-/work/2026-03-05_14-02-11'],
      ['stack picker', '#/stack-picker'], ['stack', `#/stack/${encodeURIComponent(STACK)}`], ['automations', '#/automations'],
      ['sign-ins', '#/sign-ins'], ['search', '#/search?q=api']];
    // Is the chat at its end, with the page at its end? (below)
    const clear = () => b.evaluate(() => {
      const c = document.querySelector('.chat'), main = document.querySelector('.main');
      if (!c || !c.querySelectorAll('.msg').length) return 'no chat or message';
      if (main) main.scrollTop = main.scrollHeight;
      const short = Math.round(c.scrollHeight - c.clientHeight - c.scrollTop);
      return short > 1 ? `${short} px short of its end` : 'clear';
    });
    // A phone, a narrow phone, and a desk: the same screens at 1280 draw the sidebar beside them.
    for (const [w, h] of [[390, 844], [320, 700], [1280, 900]]) {
      await b.viewport(w, h);
      for (const [name, hash, tab] of ROUTES) {
        const before = errors.length;
        await b.evaluate((x) => { location.hash = x; }, hash);
        await sleep(900);
        // The pane has no address of its own: it is the session's Screen tab. This row was once
        // `…/api-fix?tab=pane`, which the router reads as a session NAMED "api-fix?tab=pane", and
        // every row passed on a page about a session that does not exist.
        if (tab) {
          await b.evaluate((x) => [...document.querySelectorAll('.tabs [role=tab]')].find(e => e.textContent.trim() === x)?.click(), tab);
          await sleep(900);
          is(`${w} ${name}: the pane is drawn, from the session's own capture`, true,
             await b.evaluate(() => (document.querySelector('pre.pane')?.textContent || '').trim().length > 40));
        }
        const m = await b.evaluate(() => {
          const main = document.querySelector('.main');
          const doc = document.scrollingElement;
          return { drawn: !!main && main.textContent.trim().length > 0, selects: document.querySelectorAll('select').length,
                   docX: doc.scrollWidth - doc.clientWidth, mainX: main ? main.scrollWidth - main.clientWidth : -1 };
        });
        is(`${w} ${name}: drawn`, true, m.drawn);
        is(`${w} ${name}: no page error`, '', errors.slice(before).join(' | '));
        is(`${w} ${name}: no native <select>`, 0, m.selects);
        is(`${w} ${name}: the page does not scroll sideways`, true, m.docX <= 1 && m.mainX <= 1);
        // A PROJECT'S HEADER IS ONE HEIGHT BEFORE AND AFTER ITS DATA. The lead's button is drawn once
        // the grid answers, and on a phone it pushed the actions onto a second line: 49 px under a
        // finger, so term-check's tap on the Terminal tab landed on "Start the lead" one run in six
        // here and on CI's Mac, asking for a passkey and starting an agent. This route's lead is up,
        // so a lead button is put in, in each label and each language, beside that language's "New
        // session", and the header must not change height from loading (no lead button, "Loading…")
        // to loaded (the button and the counts).
        if (name === 'project') {
          const moved = await b.evaluate(async () => {
            const head = document.querySelector('.proj-head'), row = head && head.querySelector('.row'), sub = head && head.querySelector('p.muted');
            const add = row && row.lastElementChild;
            if (!add || !sub) return 'no header, actions or counts';
            const text = (e) => [...e.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).pop();
            const keep = [text(add).textContent, sub.textContent], bad = [];
            const lead = add.cloneNode(true); lead.className = 'btn ghost';
            for (const l of ['en', 'es']) {
              const x = (await import(location.origin + '/ui/words/' + l + '.js')).default;
              text(add).textContent = ' ' + x['project.newSession'];
              for (const k of ['project.leadStart', 'project.leadWake', 'project.leadResume', 'project.leadReopen']) {
                text(lead).textContent = ' ' + x[k];
                lead.remove(); sub.textContent = x['common.loading'];
                const a = head.getBoundingClientRect().height;
                row.prepend(lead); sub.textContent = `${x['project.sessions'].replace('{n}', 12)} · ${x['project.freeWts'].replace('{n}', 3)}`;
                const z = head.getBoundingClientRect().height;
                if (Math.abs(z - a) > 0.5) bad.push(`${l} "${x[k]}": ${Math.round(a)} to ${Math.round(z)} px`);
              }
            }
            lead.remove(); text(add).textContent = keep[0]; sub.textContent = keep[1];
            return bad.join(', ') || 'one height';
          });
          is(`${w} project: the header is one height before and after the lead's button lands, in both languages`, 'one height', moved);
        }
        // THE NEWEST MESSAGE CLEARS THE ASSISTANT BUTTON. The chat leaves room under its list for the
        // floating button (ui.css), and that room is only any use at the list's end: the chat jumped
        // there when a message arrived and not when its end moved, so under this route's permission
        // card it sat 29 px short as opened, the newest message's last line under the button. Asked
        // as opened, with the page scrolled to its end, and again with the screen 120 px shorter, as
        // a keyboard makes it: that moves the end every time, not only when a font lands late.
        if (name === 'session') {
          await b.evaluate(() => document.fonts.ready.then(() => 0));
          await sleep(300);
          is(`${w} session: the chat is at its end, as opened`, 'clear', await clear());
          await b.viewport(w, h - 120);
          await sleep(600);
          is(`${w} session: ...and with the screen 120 px shorter, as a keyboard makes it`, 'clear', await clear());
          await b.viewport(w, h);
          await sleep(400);
        }
        // THE SESSION'S TAB ROW FITS, Editor included. A served phone adds Terminal and Editor
        // beside Chat and Screen for a project on this machine, and demo data has no machine, so
        // the row is copied with the two added, in the page's own CSS and each language's words,
        // and every tab has to end at least 8 px inside it. Its first words, "Conversation" and
        // "Agent's screen", ran 36 px past the edge at 390 and 106 px at 320; the one-word Spanish
        // four ended 0 px inside at 320 until the narrow padding (terminal.css), a fit only on paper.
        // And the copy is as tall as its tabs: with Terminal and Editor in it the bar is a scroll
        // container, and under this route's permission card it was squashed to 12 px of 47.
        if (name === 'session') {
          const over = await b.evaluate(async () => {
            const row = document.querySelector('.tabs[role=tablist]');
            if (!row) return 'no tab row';
            const bad = [];
            for (const l of ['en', 'es']) {
              const w = (await import(location.origin + '/ui/words/' + l + '.js')).default;
              const probe = row.cloneNode(false);
              for (const k of ['sess.chat', 'sess.screen']) { const x = document.createElement('button'); x.setAttribute('role', 'tab'); x.textContent = w[k]; probe.append(x); }
              for (const k of ['term.tab.term', 'term.tab.edit']) { const x = document.createElement('a'); x.setAttribute('role', 'tab'); x.className = 'tool-tab'; x.textContent = w[k]; probe.append(x); }
              row.after(probe);
              const r = probe.getBoundingClientRect(), end = r.right - parseFloat(getComputedStyle(probe).paddingRight);
              const past = Math.round(Math.max(...[...probe.children].map(e => e.getBoundingClientRect().right)) - end);
              if (past > -8 || probe.scrollWidth > probe.clientWidth) bad.push(`${l}: ${past > 0 ? `${past} px past the edge` : `${-past} px of room`}`);
              // ...and at its full height: the copy sits in the session's column as the bar does.
              const tall = Math.round(probe.getBoundingClientRect().height);
              if (tall + 1 < probe.scrollHeight) bad.push(`${l}: squashed to ${tall} of ${probe.scrollHeight} px`);
              probe.remove();
            }
            return bad.join(', ') || 'fits';
          });
          is(`${w} session: its four tabs fit the row with 8 px to spare and at full height, in both languages`, 'fits', over);
        }
        if (tab) { await b.evaluate(() => [...document.querySelectorAll('.tabs [role=tab]')].find(e => e.textContent.trim() === 'Chat')?.click()); await sleep(300); }
      }
    }
    // A session in a stack column sits under the column's own header (stacks.jsx), so it does not
    // repeat its back link and its title there: two "← acme-api" links one above the other read as
    // two places to go back to.
    await b.evaluate((x) => { location.hash = x; }, `#/stack/${encodeURIComponent(STACK)}`);
    await sleep(900);
    is('a session in a stack has no back link or title of its own', '0 0 2', await b.evaluate(() =>
      [document.querySelectorAll('.stack-column .sess-head .back-link').length,
       document.querySelectorAll('.stack-column .sess-head h1').length,
       document.querySelectorAll('.stack-column .sess-head.embedded').length].join(' ')));
    // ── an empty page says it is empty, once ─────────────────────────────────
    // The demo data has no pending sign-in and no held wake. Pending sign-ins drew its title and
    // nothing under it, and Held items drew its hint about a held wake above "Nothing is waiting".
    const mainText = () => b.evaluate(() => document.querySelector('.main')?.textContent || '');
    await b.evaluate((x) => { location.hash = x; }, '#/sign-ins');
    await sleep(900);
    is('pending sign-ins, with none, says so', 'No sign-in is waiting for you',
       await b.evaluate(() => document.querySelector('.main .empty')?.textContent.trim() || '(nothing under the title)'));
    await b.evaluate((x) => { location.hash = x; }, '#/queue');
    await sleep(900);
    is('...and above Queue that line is not drawn', false, /No sign-in is waiting/.test(await mainText()));
    await b.evaluate((x) => { location.hash = x; }, '#/held');
    await sleep(900);
    is('held items, with none, drop the hint about a held one', false, /A wake is waiting for an empty input box/.test(await mainText()));
    is('...and say nothing is waiting', true, /Nothing is waiting on you/.test(await mainText()));
    // The tree's "└─" is drawing, not words: read aloud, every row began "box drawings light up".
    await b.evaluate((x) => { location.hash = x; }, '#/p/acme-api');
    await sleep(900);
    is("the project tree's connectors are hidden from a screen reader", 'all hidden', await b.evaluate(() => {
      const all = document.querySelectorAll('.tree-branch'), hid = document.querySelectorAll('.tree-branch[aria-hidden="true"]');
      return all.length && hid.length === all.length ? 'all hidden' : `${hid.length} of ${all.length} hidden`;
    }));
    // ── a stack's reads (SessionView `quiet`, stacks.jsx) ─────────────────────
    // Every read in fixture mode is a fetch of a fixture file, so counting fetches per session over
    // a few seconds is the read rate. At a desk the focused column reads its pane every 2.5 s and the
    // others every 15 s; on a phone only the column on screen is mounted, so it is the only one read.
    const STACK3 = JSON.stringify([{ project: 'acme-api', session: 'api-fix' }, { project: 'acme-api', session: 'docs-pass' }, { project: 'acme-api', session: 'master' }]);
    const reads = async (ms) => {
      await b.evaluate(() => {
        if (!window.__fetch0) { window.__fetch0 = window.fetch; window.fetch = (u, o) => { (window.__reads ||= []).push(String(u?.url || u)); return window.__fetch0(u, o); }; }
        window.__reads = [];
      });
      await sleep(ms);
      return b.evaluate(() => {
        const n = {};
        for (const u of window.__reads) { const m = /fixtures\/(pane|session)-acme-api-([\w-]+)\.json/.exec(u); if (m) n[`${m[1]} ${m[2]}`] = (n[`${m[1]} ${m[2]}`] || 0) + 1; }
        return n;
      });
    };
    await b.evaluate((x) => { location.hash = x; }, `#/stack/${encodeURIComponent(STACK3)}`);
    await until(() => document.querySelectorAll('.stack-column .sess-head').length === 3);
    await sleep(1500);
    const desk = await reads(8000);
    is('at a desk a stack reads the focused column\'s pane as a session does', true, (desk['pane api-fix'] || 0) >= 3);
    is('...and the others at most once in that time', '0,0', `${Math.max(0, (desk['pane docs-pass'] || 0) - 1)},${Math.max(0, (desk['pane master'] || 0) - 1)}`);
    await b.viewport(390, 844);
    await b.evaluate(() => { location.hash = '#/'; });
    await sleep(300);
    await b.evaluate((x) => { location.hash = x; }, `#/stack/${encodeURIComponent(STACK3)}`);
    await until(() => !!document.querySelector('.stack-column.stack-active .sess-head'));
    await sleep(1500);
    is('on a phone a stack mounts only the column on screen', 1, await b.evaluate(() => document.querySelectorAll('.stack-column .sess-head').length));
    const phone = await reads(6000);
    is('...and reads only that session', 'api-fix', [...new Set(Object.keys(phone).map(k => k.split(' ')[1]))].sort().join(','));
    await b.viewport(1280, 900);
    await sleep(300);
    is('at a desk the projects are beside the page, not in a drawer', true,
       await b.evaluate(() => { const s = document.querySelector('.side'); return !!s && s.getBoundingClientRect().left >= 0 && s.getBoundingClientRect().width > 200; }));
    // Automations are a switch on the daemon, and fixture mode answers like one with it off (a 404):
    // the old client then had no Automations, and the shared app had a link onto "HTTP 404".
    await b.evaluate(() => { location.hash = '#/automations'; });
    await sleep(900);
    is('automations switched off: no link to them, and their address says this server has none', 'false true',
       await b.evaluate(() => [[...document.querySelectorAll('.side a.nav')].some(a => /automations/i.test(a.textContent)),
                               /does not have this page/.test(document.querySelector('.main')?.textContent || '')].join(' ')));
    await b.viewport(390, 844);
    await sleep(300);
    // "Nothing scrolls sideways" is also what a blind measurement says, so it is shown seeing
    // one: a 900px child put into the page has to read as overflow.
    is('...and the measurement sees a page that does scroll sideways', true, await b.evaluate(() => {
      const d = document.createElement('div'); d.style.cssText = 'width:900px;height:1px';
      const main = document.querySelector('.main'); main.appendChild(d);
      const doc = document.scrollingElement;
      const seen = doc.scrollWidth - doc.clientWidth > 1 || main.scrollWidth - main.clientWidth > 1;
      d.remove(); return seen;
    }));

    // ── the drawer: the projects, a heading per profile ───────────────────────
    await b.evaluate(() => { location.hash = '#/'; });
    await sleep(600);
    await b.evaluate(() => document.querySelector('.topbar .icon-btn')?.click());
    is('the menu opens the drawer', true, !!(await until(() => !!document.querySelector('.side.open'))));
    is('...holding every project', 'acme-api,acme-web,billing-svc,scratch,toolbox',
       (await texts('.side.open .side-list .nav .grow')).sort().join(','));
    is('...under a heading per profile, in the projects file\'s order', 'work,personal', (await texts('.side.open .side-prof .grow')).join(','));
    is('...with no machine headings for one machine', 0, (await texts('.side.open .side-host')).length);
    // ── the drawer folds: a button per heading, the rows go with it, the rollup stays ──
    const profBtn = (name) => b.evaluate((nm) => { const x = [...document.querySelectorAll('.side.open button.side-fold.side-prof')].find(e => e.textContent.includes(nm)); return x ? x.getAttribute('aria-expanded') : null; }, name);
    is('each profile heading is a button that says whether it is open', 'true,true',
       [await profBtn('work'), await profBtn('personal')].join(','));
    // A load locks the app again; the demo way past it comes back each time.
    const reenter = async (why) => {
      await b.call('Page.navigate', { url: 'about:blank' });
      await until(() => location.href === 'about:blank');
      loads.go(srv.base + '/');
      await loads.past(why, 'the top bar', () => !!document.querySelector('.topbar .icon-btn'));
      await sleep(600);
    };
    const rowsNow = async () => (await texts('.side.open .side-list a.nav .grow')).sort().join(',');
    const clickProf = (name) => b.evaluate((nm) => [...document.querySelectorAll('.side.open button.side-fold.side-prof')].find(e => e.textContent.includes(nm)).click(), name);
    const workSum = await b.evaluate(() => [...document.querySelectorAll('.side.open .side-list a.nav')].filter(a => ['acme-api', 'acme-web', 'toolbox', 'billing-svc'].includes(a.querySelector('.grow').textContent.trim()))
      .reduce((n, a) => n + (Number((a.querySelector('.badge,.n') || {}).textContent) || 0), 0));
    const profH = () => b.evaluate(() => { const x = [...document.querySelectorAll('.side.open button.side-fold.side-prof')].find(e => e.textContent.includes('work')); return x.getBoundingClientRect().height; });
    const hOpen = await profH();
    await clickProf('work');
    await sleep(200);
    is('a heading keeps its height whether open or closed', hOpen, await profH());
    is('a tap folds the profile, and its rows leave the page', 'scratch', await rowsNow());
    is('...the heading says it is closed', 'false', await profBtn('work'));
    is('...and now carries the summed count and a light', `${workSum} true`, await b.evaluate(() => {
      const x = [...document.querySelectorAll('.side.open button.side-fold.side-prof')].find(e => e.textContent.includes('work'));
      return `${Number((x.querySelector('.badge,.n') || {}).textContent) || 0} ${!!x.querySelector('.led')}`; }));
    is('...kept in this browser for the next load', '1', await b.evaluate(() => { try { return String(Object.keys(JSON.parse(localStorage.getItem('ghostfleet.side.folded'))).length); } catch { return 'none'; } }));
    await reenter('a folded profile');
    await b.evaluate(() => document.querySelector('.topbar .icon-btn')?.click());
    await until(() => !!document.querySelector('.side.open .side-prof'));
    is('...and still folded after a reload', 'scratch', await rowsNow());
    await b.evaluate(() => { const i = document.querySelector('.side.open .search'); i.value = 'toolbox'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(200);
    is('a search finds a project inside the folded group', 'toolbox', await rowsNow());
    await b.evaluate(() => { const i = document.querySelector('.side.open .search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(200);
    is('...and clearing it puts the fold back', 'scratch', await rowsNow());
    await clickProf('work');
    await sleep(200);
    is('a second tap opens it again', 'acme-api,acme-web,billing-svc,scratch,toolbox', await rowsNow());
    await b.evaluate(() => document.querySelector('.side-scrim')?.click());

    // Storage that throws: the list still draws, every group open, and a tap still folds for the session.
    const denied = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const t = () => { throw new Error('denied'); };
      try { Object.defineProperty(window, 'localStorage', { get: t, configurable: true }); } catch {} })()` });
    await reenter('storage that throws');
    await b.evaluate(() => document.querySelector('.topbar .icon-btn')?.click());
    // Nor can the choice of the whole app be read (whole-app.mjs): it opens in Ghosts, and is left by the row a person has.
    await until(() => !!document.querySelector('.side.open .to-fleet'));
    await b.evaluate(() => document.querySelector('.side.open .to-fleet')?.click());
    await until(() => location.hash === '#/' && !document.querySelector('.to-fleet'));
    await b.evaluate(() => { location.hash = '#/settings'; }); await sleep(400);
    await b.evaluate(() => { location.hash = '#/'; }); await sleep(400);
    await b.evaluate(() => { if (!document.querySelector('.side.open')) document.querySelector('.topbar .icon-btn')?.click(); });
    await until(() => !!document.querySelector('.side.open .side-prof'));
    is('with storage refused the way out of Ghosts is taken all the same, and holds for the visit', ['#/', 0], await b.evaluate(() => [location.hash, document.querySelectorAll('.to-fleet').length]));
    is('...and the list still draws, all open', 'acme-api,acme-web,billing-svc,scratch,toolbox', await rowsNow());
    await clickProf('work');
    await sleep(200);
    is('...and a tap still folds', 'scratch', await rowsNow());
    await b.evaluate(() => document.querySelector('.side-scrim')?.click());
    // The stand-in is for this block only: left in, every later load throws on the first storage read.
    await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: denied.identifier });

    // One project's grid read that never answers must not hold the whole list on "Loading...": the
    // old adapter waited on every grid with no deadline. The list draws once the read is given up
    // (8 s), and a later poll asks for that grid again. The page is the desk's, where the list is
    // always beside the page.
    {
      const hung = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        // The adapter asks for the list without its rollup (api.js getProjects), so the only read of
        // this grid on the way to the list is the adapter's own, for the sessions. It never answers.
        const f = window.fetch.bind(window); window.__hung = [];
        window.fetch = (u, ...r) => { const s = String(u && u.url || u);
          if (/fixtures\\/grid-acme-api\\.json/.test(s)) {
            const ask = { at: performance.now(), over: false }, read = new Promise(() => {});
            read.finally(() => { ask.over = true; }); window.__hung.push(ask); return read;
          }
          return f(u, ...r); };
      })()` });
      await b.viewport(1280, 900);
      await reenter('a grid read that never answers');
      // EACH WAIT COUNTS FROM THE MOMENT THE PAGE ASKED FOR THAT GRID, in the page's own clock. A
      // fixed sleep counted from the unlock, so a slow start took its time out of the 3 s to spare.
      // And the read still has to be out when the list is there: a list drawn after an answer, or
      // with that grid never asked for, says nothing about a read that hangs.
      const sinceAsked = async (ms, fn) => {
        await until(() => window.__hung.length > 0);
        for (;;) {
          const [v, gone] = await b.evaluate(`(ms) => [(${fn})(), !window.__hung.length || performance.now() - window.__hung[0].at > ms]`, ms);
          if (v || gone) return v;
          await sleep(100);
        }
      };
      const ALL = 'acme-api,acme-web,billing-svc,scratch,toolbox';
      const listNow = `() => {
        const names = [...document.querySelectorAll('.side-list a.nav .grow')].map(x => x.textContent.trim()).sort().join(',');
        const first = window.__hung[0];
        window.__list = [names, /Loading/.test(document.querySelector('.side-list')?.textContent || ''), !first ? 'never asked' : first.over ? 'answered' : 'unanswered'].join(' ');
        return names === '${ALL}' && window.__list;
      }`;
      // 8 s is the adapter's own limit on the read, and the rest is for a slow machine to draw in.
      const list = await sinceAsked(15000, listNow);
      is('a grid read that never answers leaves the list drawn, not on Loading...', `${ALL} false unanswered`, list || await b.evaluate(() => window.__list));
      is('...and a later poll asks for it again', true, await sinceAsked(25000, '() => window.__hung.length >= 2'));
      await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: hung.identifier });
      await b.viewport(390, 844);
      await reenter('back to a fleet that answers');
    }

    // ── the lead's actions, and the verbs this server refuses ─────────────────
    const menuOf = async (hash) => {
      await b.evaluate((x) => { location.hash = x; }, hash);
      // ITS header, not the last one's: a change of screen is drawn after the old one is
      // pictured (web/ui/motion.js), a frame on, and More is in the page all the while.
      const who = decodeURIComponent(hash.split('/').pop());
      await until((w) => document.querySelector('.main .sess-head h1')?.textContent === w && !!document.querySelector('.sess-tools .menu-wrap .btn'), who);
      await b.evaluate(() => document.querySelector('.sess-tools .menu-wrap .btn').click());
      await until(() => !!document.querySelector('.sess-tools .menu'));
      const r = { menu: await texts('.sess-tools .menu button'), tools: await texts('.sess-acts > .btn') };
      await b.evaluate(() => document.querySelector('.sess-tools .menu-wrap .btn').click());
      return r;
    };
    const lead = await menuOf('#/p/acme-api/s/master');
    is('the lead is offered no stop', false, lead.menu.some(x => /^Stop/.test(x)));
    is('...no rename', false, lead.menu.some(x => /^Rename/.test(x)));
    is('...and no pause', false, lead.tools.some(x => /Pause/.test(x)));
    const worker = await menuOf('#/p/acme-api/s/api-fix');
    is('a worker is offered a stop, and one that removes its checkout', 'Stop and delete worktree…,Stop session…',
       worker.menu.filter(x => /^Stop/.test(x)).sort().join(','));
    is('...and a rename', true, worker.menu.some(x => /^Rename/.test(x)));
    is('...and not the label or the schedule, which this server refuses', '', worker.menu.filter(x => /label|Schedule/i.test(x)).join(','));

    // ── another agent, with the thread (switch.jsx) ───────────────────────────
    // The lead and a worker alike: it is fleet-model's, which moves a lead as readily as a worker.
    // A SHEET at this width, never inline: docked to the bottom edge, full width. The rows are
    // fleet-model --models (fixtures/models.json), the session's own marked; the button names the
    // pick; the call that goes out is fleet_model with `<agent>:<model>` and the message as typed,
    // read back from the fixture's own record of it; and the header says the new agent after.
    // The entry needs the card, so the menu is opened once the header has drawn from it (its
    // branch), not as soon as the page is there: menuOf above can read a menu drawn before.
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/master'; });
    await until(() => document.querySelector('.main .sess-head h1')?.textContent === 'master'
      && !!document.querySelector('.sess-meta .pill') && !document.querySelector('.sess-head .sk-ghost') && !!document.querySelector('.sess-tools .menu-wrap .btn'));
    await b.evaluate(() => document.querySelector('.sess-tools .menu-wrap .btn').click());
    const leadSw = !!(await until(() => [...document.querySelectorAll('.sess-tools .menu button')].some(x => /^Switch agent/.test(x.textContent.trim()))));
    is('a running session is offered another agent, the lead and a worker alike', 'true true',
       `${leadSw} ${worker.menu.some(x => /^Switch agent/.test(x))}`);
    await clickText('.sess-tools .menu button', 'Switch agent');
    await until(() => document.querySelectorAll('.agent-switch .switch-row').length > 3);
    // Measured once it has landed: it slides up from 24 px below (ui.css sheet-up), and a box
    // read mid-slide sits 2.6 px under the edge it is docked to.
    await b.evaluate(() => Promise.all((document.querySelector('.agent-switch')?.closest('.modal').getAnimations() || []).map(a => a.finished)));
    const sw = await b.evaluate(() => {
      const m = document.querySelector('.agent-switch')?.closest('.modal'); if (!m) return null;
      const r = m.getBoundingClientRect();
      return { sheet: m.classList.contains('sheet') && Math.round(r.bottom) === innerHeight && Math.round(r.width) === innerWidth, box: `bottom ${r.bottom} of ${innerHeight}, width ${r.width} of ${innerWidth}`,
               groups: [...m.querySelectorAll('.switch-group h3')].map(x => x.textContent).join(','),
               now: [...m.querySelectorAll('.switch-row')].filter(x => x.querySelector('.tag')).map(x => x.closest('.switch-group').querySelector('h3').textContent + ' / ' + x.querySelector('.switch-name').textContent).join(','),
               off: m.querySelector('footer .btn.primary').disabled };
    });
    is('...in a sheet docked to the bottom edge, full width', true, sw?.sheet || sw?.box);
    is('...listing each agent with its models', 'Claude Code,Codex', sw?.groups);
    is('...the one the session runs marked, and nothing to press before a pick', 'Claude Code / Last used, or default true', `${sw?.now} ${sw?.off}`);
    await b.evaluate(() => { const g = [...document.querySelectorAll('.switch-group')].find(x => x.querySelector('h3').textContent === 'Codex');
                             [...(g?.querySelectorAll('.switch-row') || [])].find(x => /GPT-6\.2-Sol/.test(x.textContent))?.click(); });
    const SWMSG = '  Carry on with `make test` in $HOME/acme-api.\n\n';
    await b.evaluate((m) => { const ta = document.querySelector('.agent-switch textarea'); if (ta) { ta.value = m; ta.dispatchEvent(new Event('input', { bubbles: true })); } }, SWMSG);
    is('...the button names the pick', 'Switch to Codex · GPT-6.2-Sol', await until(() => { const x = document.querySelector('.agent-switch')?.closest('.modal').querySelector('footer .btn.primary'); return x && /GPT/.test(x.textContent) ? x.textContent.trim() : null; }));
    await b.evaluate(() => document.querySelector('.agent-switch')?.closest('.modal').querySelector('footer .btn.primary')?.click());
    // Open before, gone after: "gone" alone is true of a sheet that never opened.
    is('...pressing it closes the sheet', 'true true', `${!!sw} ${!!(await until(() => !document.querySelector('.agent-switch')))}`);
    is('...and sends fleet_model, with the message exactly as typed', JSON.stringify({ project: 'acme-api', session: 'master', model: 'codex:gpt-6.2-sol', message: SWMSG }),
       await b.evaluate(async () => JSON.stringify((await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'fleet_model').map(r => r.args)[0] || null)));
    await b.evaluate(() => document.querySelector('.sess-tools .more-btn').click());
    is('...and More says the agent it runs now', 'codex', await until(() => [...document.querySelectorAll('.menu-info .tag.agent:not(.switching)')].map(x => x.textContent.trim()).join(',') || null));
    await b.evaluate(() => document.querySelector('.sess-tools .more-btn').click());
    // Back to the shipped fixture, so no later row reads a lead the switch moved.
    await b.evaluate(async () => (await import('./api.js')).resetOverlay());

    // ── what Jarvis is waiting on a yes for, answered from the first page ─────
    // The old Jarvis screen's list, which the one assistant draws now (assistant.jsx Proposals): on
    // the first page beside the sea (home.jsx), where the home card drew it, and in the panel.
    // The fixture holds one proposal. A No costs no passkey, so it can be pressed here; the Yes is
    // the adapter's assertFor, the same path as every passkey verb.
    await b.evaluate(() => { location.hash = '#/'; });
    await until(() => !!document.querySelector('.sea-page .proposal-return'));
    await clickText('.sea-page .proposal-return', '');
    const ask = await until(() => { const r = document.querySelector('.sea-page .as-ask'); return r && [r.querySelector('.grow'), ...r.querySelectorAll('button')].map(n => n.textContent.replace(/\s+/g, ' ').trim()).join(' | '); });
    is('the first page lists what Jarvis waits on a yes for', 'Jarvis asks: stop acme-api/docs-pass and remove its worktree? K7Q2 | Yes | No', ask);
    is('...in the app dialog', true, await b.evaluate(() => !!document.querySelector('.sea-page [role=dialog] .as-asks')));
    // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
    await until(() => [...document.querySelectorAll('.sea-page .as-ask button')].every(n => n.getAttribute('aria-disabled') !== 'true'));
    await clickText('.sea-page .as-ask button', '^No$');
    is('...a No answers it, and it leaves the list', true, !!(await until(() => !document.querySelector('.sea-page .as-ask'))));
    is('...saying what will not happen', true, !!(await until(() => /Jarvis will not stop acme-api\/docs-pass/.test(document.querySelector('.toasts')?.textContent || ''))));
    // The toast follows the button; what was SENT is the fixture's own record of the call, read
    // from the module instance the app runs (the same URL, so the same module).
    is('...and what was sent is a no, for that proposal', '[{"id":"K7Q2","answer":"no"}]', await b.evaluate(async () =>
      JSON.stringify((await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'jarvis_confirm').map(r => r.args))));

    // ── "Turn on notifications", offered after an unlock (src/push.js offerWanted) ──
    // Demo data cannot subscribe, so the bar is never drawn here; the rule that decides it is
    // asked directly, from the same module instance the app runs (the source is served as written).
    is('demo data is offered no notifications', false, await b.evaluate(() => !!document.querySelector('.notify-bar')));
    is('the offer: who is asked', 'yes no no no no yes no', await b.evaluate(async () => {
      const { offerWanted } = await import('./src/push.js');
      const now = 1e12, day = 86400e3, base = { server: true, token: true, blocked: '', laterAt: 0, now, on: false };
      return [base, { ...base, server: false }, { ...base, token: false }, { ...base, blocked: 'iOS only allows…' },
              { ...base, laterAt: now - day }, { ...base, laterAt: now - 4 * day }, { ...base, on: true }]
        .map(c => offerWanted(c) ? 'yes' : 'no').join(' ');
    }));
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/master'; });

    // ── a poll does not take the keyboard away (a session with no pending request) ──
    await until(() => document.querySelector('.sess-title h1')?.textContent === 'master' && !!document.querySelector('.composer textarea'));
    await b.evaluate(() => { const ta = document.querySelector('.composer textarea'); ta.__mark = 1; ta.focus(); });
    await b.call('Input.insertText', { text: 'half a sentence' });
    await sleep(6500);                                   // past one 5 s poll, and its answer
    const kept = await b.evaluate(() => { const a = document.activeElement; return { same: !!a && a.__mark === 1, value: a?.value || '' }; });
    is('the composer keeps its node across a poll', true, kept.same);
    is('...and its text', 'half a sentence', kept.value);

    // ── the keyboard: the app follows the visible area while it is up ────────
    await b.evaluate(() => window.__vv(431));
    await sleep(100);
    const up = await b.evaluate(() => ({ kb: document.documentElement.classList.contains('kb'),
      h: document.documentElement.style.getPropertyValue('--app-h'), box: Math.round(document.getElementById('app').getBoundingClientRect().height),
      scrolled: scrollY, composer: Math.round(document.querySelector('.composer')?.getBoundingClientRect().bottom || 0) }));
    is('a keyboard is noticed while typing', true, up.kb);
    is('...the app is sized to what is visible', '431px', up.h);
    is('...and laid out to it', 431, up.box);
    is('...so the composer sits above it', true, up.composer > 0 && up.composer <= 431);
    is('...and the window was not scrolled', 0, up.scrolled);
    await b.evaluate(() => { document.activeElement?.blur(); window.__vv(null); });
    await sleep(100);
    const down = await b.evaluate(() => ({ kb: document.documentElement.classList.contains('kb'),
      h: document.documentElement.style.getPropertyValue('--app-h'), top: document.documentElement.style.getPropertyValue('--app-top') }));
    is('...and when it goes, the class goes', false, down.kb);
    is('...and both properties are REMOVED, not emptied', '|', `${down.h}|${down.top}`);
    // A pinch zoom shrinks the visual viewport too; with nothing being typed into it is not a
    // keyboard, and the layout is left alone.
    await b.evaluate(() => window.__vv(431));
    await sleep(100);
    is('a smaller visual viewport with nothing focused is not a keyboard', false,
       await b.evaluate(() => document.documentElement.classList.contains('kb')));
    await b.evaluate(() => window.__vv(null));
    // A CONNECTED KEYBOARD. iOS shows only its accessory bar, about 64pt, which is under the 120 px
    // the on-screen keyboard is told by, and pans the visual viewport about 68pt down to show the
    // box over it: seen on the simulator, the top bar went off the top of the screen until the
    // field lost the focus. A pan while a field has the focus pins the app as well.
    const pinGeo = () => b.evaluate(() => {
      const r = document.getElementById('app').getBoundingClientRect();
      return `top ${Math.round(r.top)}, ${Math.round(r.height) === innerHeight ? 'the full height' : `${Math.round(r.height)} tall`}, visible from ${Math.round(visualViewport.offsetTop)}`;
    });
    await b.evaluate(() => { document.querySelector('.composer textarea').focus(); window.__vv(innerHeight - 68, 68); });
    await sleep(100);
    is('a connected keyboard\'s bar, the visible area panned 68 px: the app\'s top is the visible area\'s',
       'top 68, ' + (await b.evaluate(() => innerHeight - 68)) + ' tall, visible from 68', await pinGeo());
    // iOS may put the pan back once the box shows. A pin that let go then would hand the box back
    // to the bar, to be panned again.
    await b.evaluate(() => window.__vv(innerHeight - 68, 0));
    await sleep(100);
    is('...and it holds when iOS puts the pan back, the visible area still short',
       'top 0, ' + (await b.evaluate(() => innerHeight - 68)) + ' tall, visible from 0', await pinGeo());
    await b.evaluate(() => { document.activeElement?.blur(); window.__vv(null); });
    await sleep(100);
    is('...and lets go when the field does', 'top 0, the full height, visible from 0', await pinGeo());
    // A pan with nothing to type into is the page's own (a zoomed page let go, an overscroll).
    await b.evaluate(() => window.__vv(innerHeight - 68, 68));
    await sleep(100);
    is('a pan with no field focused is not a keyboard', false, await b.evaluate(() => document.documentElement.classList.contains('kb')));
    await b.evaluate(() => window.__vv(null));
    await sleep(100);
    // A window made shorter at a desk, with the box focused, is short with no pan: not a keyboard.
    await b.evaluate(() => { document.querySelector('.composer textarea').focus(); window.__vv(innerHeight - 64, 0); });
    await sleep(100);
    is('a visible area a little short, never panned, is not a keyboard even with the box focused', false,
       await b.evaluate(() => document.documentElement.classList.contains('kb')));
    await b.evaluate(() => { document.activeElement?.blur(); window.__vv(null); });
    await sleep(100);
    // ── WITH THE KEYBOARD UP THERE IS STILL A CONVERSATION ──────────────────
    // Reported from an installed phone as "the chat completely disappears". Measured on an iPhone
    // 17e simulator, standalone from its home-screen icon: the page is 797 tall and the on-screen
    // keyboard leaves 394 of it, and the top bar took 45, the demo bar 26, the session's header 145
    // (three rows: the back link, the ship and name over the state's line, the controls), the tabs
    // 47 and the composer 120. The conversation had 36 px, which is its own padding, and showed
    // not one line of text. The keyboard pin was right (the app was 394 tall, from the top); there
    // was no room. The header is one row on a phone now, the same height whether the keyboard is
    // up or down, and the strip left over holds the newest message whole.
    //   Scrolled to the end with the keyboard down, as a conversation opens, and not again: keeping
    // the newest message in view as the keyboard rises is viewport.js's part of this.
    await b.viewport(390, 797);
    await sleep(200);
    const headDown = await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = c.scrollHeight;
      return Math.round(document.querySelector('.main .sess-head').getBoundingClientRect().height); });
    await b.evaluate(() => { document.querySelector('.composer textarea').focus(); window.__vv(394); });
    await sleep(300);
    const strip = await b.evaluate(() => {
      const c = document.querySelector('.chat'), r = c.getBoundingClientRect();
      const top = r.top, bot = Math.min(r.bottom, document.querySelector('.composer').getBoundingClientRect().top);
      // a line is a row of text wholly between the two; an author's name and its time are one row
      const rows = [];
      const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) {
        if (!n.textContent.trim()) continue;
        const rg = document.createRange(); rg.selectNodeContents(n);
        for (const x of rg.getClientRects())
          if (x.height > 4 && x.top >= top - 0.5 && x.bottom <= bot + 0.5 && !rows.some(y => Math.abs(y - x.top) < 4)) rows.push(x.top);
      }
      const last = [...c.querySelectorAll('.msg')].at(-1)?.getBoundingClientRect();
      return { lines: rows.length, head: Math.round(document.querySelector('.main .sess-head').getBoundingClientRect().height),
               last: !last ? 'no message' : last.top >= top - 0.5 && last.bottom <= bot + 0.5 ? 'whole'
                 : `${Math.round(Math.max(0, Math.min(last.bottom, bot) - Math.max(last.top, top)))} px of its ${Math.round(last.height)}` };
    });
    is('390 x 797, the keyboard up and 394 visible (an iPhone 17e, installed): the newest message shows whole', 'whole', strip.last);
    is('...with three lines of the conversation or more', true, strip.lines >= 3 ? true : `${strip.lines} lines`);
    is('...under a header the height it is with the keyboard down', headDown, strip.head);
    await b.evaluate(() => { document.activeElement?.blur(); window.__vv(null); });
    await b.viewport(390, 844);
    await sleep(100);

    // ── the owner's music ─────────────────────────────────────────────────────
    is('nothing on the way through claimed the audio session', '', (await b.evaluate(() => window.__audio)).join(','));

    // ── a draft per session (web/ui/drafts.js) ────────────────────────────────
    // master's box holds "half a sentence" from above. Each session's box is its own, and the
    // words come back after leaving, after a reload, and go only when a send of them succeeds.
    const boxOf = async (hash) => {
      await b.evaluate((x) => { location.hash = x; }, hash);
      await until((x) => location.hash === x && !!document.querySelector('.composer textarea'), hash);
      await sleep(300);
      return b.evaluate(() => document.querySelector('.composer textarea').value);
    };
    is('another session\'s box is its own', '', await boxOf('#/p/acme-api/s/api-fix'));
    is('...and the draft is there on coming back', 'half a sentence', await boxOf('#/p/acme-api/s/master'));
    // The files a draft had cannot survive a reload; the draft remembers how many, and says so.
    await b.evaluate(() => {
      const o = JSON.parse(localStorage.getItem('gfw.drafts') || '{}');
      o['acme-api\x1fmaster'] = { ...o['acme-api\x1fmaster'], files: 2 };
      localStorage.setItem('gfw.drafts', JSON.stringify(o));
      location.reload();
    });
    await loads.past('a draft kept');
    is('...and after a reload', 'half a sentence', await boxOf('#/p/acme-api/s/master'));
    is('...saying how many of its files the reload dropped', '2 files attached to this draft did not survive the reload. Attach them again. OK',
       (await texts('.composer .att-lost')).join(' ').replace(/\s+/g, ' '));
    await clickText('.composer .att-lost button', '^OK$');
    is('...until that has been read', 0, (await texts('.composer .att-lost')).length);
    await b.evaluate(() => document.querySelector('.composer button[type=submit]')?.click());
    is('a send that succeeds empties the box', true, !!(await until(() => document.querySelector('.composer textarea')?.value === '')));
    is('...and the draft goes with it', '', await boxOf('#/p/acme-api/s/api-fix') + await boxOf('#/p/acme-api/s/master'));
    is('...from storage too', false, await b.evaluate(() => 'acme-api\x1fmaster' in JSON.parse(localStorage.getItem('gfw.drafts') || '{}')));

    // ── a reload keeps its place ──────────────────────────────────────────────
    // The place is the address (web/ui/history.js): a reload, a link opened or a desk tab whose
    // session ran out goes back through the lock and lands where it was, not on the main page.
    await b.evaluate(() => { location.hash = '#/p/acme-web'; });
    await sleep(400);
    await b.evaluate(() => location.reload());
    await loads.past('its place kept');
    await sleep(600);
    is('...and lands where it was', '#/p/acme-web', await b.evaluate(() => location.hash));
    await until(() => /acme-web/.test(document.querySelector('.main h1')?.textContent || ''));
    is('...drawing that project', true, await b.evaluate(() => /acme-web/.test(document.querySelector('.main h1')?.textContent || '')));

    // ── an address changed the moment the app appears ─────────────────────────
    // The router reads the address when it first draws and listens only from after that paint, so a
    // change in between (a link handled at start-up, a notification's way in) fired its hashchange
    // to nobody: the address said the queue and the page went on drawing the main page. The window
    // is one frame, so the change is made from inside the page, in the task that sees the app appear;
    // polled from here across a round trip, it lands after the listener and passes on broken code.
    await b.evaluate(() => { location.hash = '#/'; location.reload(); });
    await loads.lock('an address changed as the app draws');
    loads.pressedInPage();
    await b.evaluate(() => new Promise((ok) => {
      [...document.querySelectorAll('.auth-card button')].find(x => new RegExp(__W.bypass, 'i').test(x.textContent)).click();
      const t0 = Date.now();
      const tick = () => {
        if (document.querySelector('.app')) { location.hash = '#/queue'; ok(true); }
        else if (Date.now() - t0 > 15000) ok(false);
        else setTimeout(tick, 0);
      };
      tick();
    }));
    await loads.app('an address changed as the app draws');
    await sleep(900);
    is('an address changed as the app first draws is the page it shows', 'Queue',
       await b.evaluate(() => document.querySelector('.main h1')?.textContent.trim() || ''));

    // ── paired machines: a heading per machine, and one that is down says so ──
    // A red here once came with the page drawing neither the lock nor the app for over a minute after
    // the reload, on CI's Mac and in none of fifteen loops of this sequence locally, and the row said
    // only "0". A load that does not open says so itself now (reloads.mjs), and a count that is not 2
    // carries what the page held then.
    for (const mode of ['online', 'offline']) {
      await b.evaluate((m) => { localStorage.setItem('gf.fixture.paired', m); location.hash = '#/'; location.reload(); }, mode);
      await loads.past(`paired machines, ${mode}`);
      await b.evaluate(() => document.querySelector('.topbar .icon-btn')?.click());
      await until(() => document.querySelectorAll('.side.open .side-host').length > 1);
      const hosts = await b.evaluate(() => [...document.querySelectorAll('.side.open .side-host')].map(h => `${h.querySelector('.grow')?.textContent}:${h.querySelector('small')?.textContent || ''}`));
      const page = hosts.length === 2 ? '' : await b.evaluate(() => JSON.stringify({
        ready: document.readyState, lock: !!document.querySelector('.auth-card'), app: !!document.querySelector('.app'),
        drawer: !!document.querySelector('.side.open'), nodes: document.body ? document.body.getElementsByTagName('*').length : -1,
        sw: !!(navigator.serviceWorker && navigator.serviceWorker.controller), hash: location.hash,
        scripts: performance.getEntriesByType('resource').filter(r => /\.js$/.test(r.name)).map(r => `${r.name.replace(location.origin, '')}:${Math.round(r.duration)}ms`).join(' '),
      })).catch(e => 'no answer: ' + e.message);
      is(`${mode}: a heading per machine, this one first`, 2, page ? `${hosts.length}; ${page}` : hosts.length);
      is(`${mode}: ...this one says so`, true, /:this machine$/.test(hosts[0] || ''));
      if (mode === 'online') {
        is('online: the peer\'s projects are under it, without their @key', true,
           await b.evaluate(() => { const hs = [...document.querySelectorAll('.side.open .side-list > *')]; const i = hs.findIndex(n => n.classList.contains('side-host') && n !== hs[0]);
             return hs.slice(i + 1).some(n => n.matches('.nav') && /^acme-api$/.test(n.querySelector('.grow')?.textContent || '')); }));
      } else {
        is('offline: the peer keeps its heading and says it is not answering', true, /:not answering$/.test(hosts[1] || ''));
      }
    }

    // ── a session opened cold, from its link ─────────────────────────────────
    // As a notification opens one: the app loads on the session's address and lands there past the
    // lock. Reached by its hash the chat was short of its end only some of the time (the picture in
    // docs/mobile/session.png was one); opened cold it sat 29 px short every time, the newest
    // message's last line short of its end. After every screen above, because the load
    // locks the app again.
    //   COLD MEANS A NEW DOCUMENT, and a navigate is not one when only the fragment differs. From
    // `/#/` to `/#/p/acme-api/s/api-fix` Chrome moves within the page it has: no loader, no lock,
    // the app's own state carried over. This row was written that way first, and measured: a mark
    // left on the window survived the "load", the wait for the lock ran its whole 15 s on every run,
    // and the chat it judged was the warm one. So the page goes to about:blank first, and the row
    // below says the load was a page of its own that came up locked.
    await b.viewport(390, 844);
    await b.evaluate(() => { window.__warm = 1; });
    await b.call('Page.navigate', { url: 'about:blank' });
    await until(() => location.href === 'about:blank');
    loads.go(srv.base + '/#/p/acme-api/s/api-fix');
    await loads.lock('a session opened cold');
    is('390 session, opened cold from its link: a page of its own, come up locked', 'yes yes',
       await b.evaluate(() => `${window.__warm ? 'no' : 'yes'} ${document.querySelector('.auth-card') ? 'yes' : 'no'}`));
    await loads.press();
    await loads.app('a session opened cold', 'the conversation and its box', () => document.querySelectorAll('.chat .msg').length > 3 && !!document.querySelector('.composer'));
    await b.evaluate(() => document.fonts.ready.then(() => 0));
    await sleep(300);
    is('390 session, opened cold from its link: the chat is at its end', 'clear', await clear());

    // ── waiting is a skeleton, where the data will be (web/ui/skeleton.jsx) ───────────────
    // Every fixture read is held back two seconds, by a wrapper put in before the page's own code
    // (a reload, so the adapter is new and has kept no answer to paint instead). A screen then has
    // two seconds of waiting to draw, which on a laptop reading local files it otherwise never has.
    //   WHAT IS HELD: the blocks of the page that are there while it waits are marked and
    // measured, and measured again once the data has landed. None may have moved, and the first
    // thing the data drew must stand where the skeleton stood.
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const f0 = window.fetch.bind(window);
      window.fetch = async (u, o) => {
        const ms = window.__holdMs == null ? Number(sessionStorage.getItem('gf.test.hold') || 0) : window.__holdMs;
        const at = String((u && u.url) || u);
        const more = /fixtures\\/grid-/.test(at) ? Number(sessionStorage.getItem('gf.test.holdgrid') || 0) : 0;
        if (ms && /fixtures\\//.test(at)) await new Promise(r => setTimeout(r, ms + more));
        return f0(u, o);
      };
    })();` });
    const midLoad = () => b.evaluate(() => {
      const sk = document.querySelector('.main .sk:not(.sk-line)');
      const page = document.querySelector('.main .page');
      if (!page) return { sk: false, why: 'no page' };
      let i = 0;
      const kept = {};
      for (const el of page.querySelectorAll(':scope > *, :scope > * > *, :scope > * > * > *')) {
        if (el.closest('.sk') || !el.getClientRects().length) continue;
        // A layer that moves by its own transform animation (the sea's swell drifts 3 px every
        // half second) is motion, not the data pushing it: a layout shift is a box moved by
        // layout, and this read sees transforms too, so it read the swell as a shift.
        if (el.getAnimations().some(a => a.playState === 'running' && a.effect?.getKeyframes?.().some(k => 'transform' in k))) continue;
        const r = el.getBoundingClientRect();
        el.dataset.mid = String(i);
        kept[i++] = [Math.round(r.top), Math.round(r.left), el.className || el.tagName];
      }
      const cs = sk ? getComputedStyle(sk) : null;
      return { sk: !!sk, shown: cs ? cs.visibility : '', delay: cs ? cs.animationDelay : '', name: cs ? cs.animationName : '',
               top: sk ? Math.round(sk.getBoundingClientRect().top) : null, kept, words: /Loading…|Reading the fleet…|Reading…/.test(page.textContent) };
    });
    const landed = (dataSel) => b.evaluate((sel) => {
      const moved = [];
      for (const el of document.querySelectorAll('.main .page [data-mid]')) {
        const r = el.getBoundingClientRect(), was = window.__mid[el.dataset.mid];
        if (was && el.getClientRects().length && (Math.abs(Math.round(r.top) - was[0]) > 1 || Math.abs(Math.round(r.left) - was[1]) > 1))
          moved.push(`${was[2] || '?'}: ${was[0]} to ${Math.round(r.top)} px`);
      }
      const first = document.querySelector(sel);
      return { moved: moved.slice(0, 3).join(', ') || 'none moved', top: first ? Math.round(first.getBoundingClientRect().top) : null,
               sk: !!document.querySelector('.main .sk:not(.sk-line)') };
    }, dataSel);
    // [name, address, the data's first block, the box the skeleton stands in for]
    const WAITS = [['home', '#/', '.sea-map .sea-stage:not(.sk)', true], ['project', '#/p/acme-api', '.main .group .cards', false],
                   ['queue', '#/queue', '.main .extra-grid .card, .main .page > .empty', false], ['search', '#/search?q=api', '.main .extra-grid', false],
                   ['reviews', '#/reviews', '.main .extra-grid .card', false]];
    for (const [w, h] of [[390, 844], [1280, 900]]) {
      await b.viewport(w, h);
      await b.evaluate(() => { sessionStorage.setItem('gf.test.hold', '2000'); location.hash = '#/'; });
      await sleep(200);
      await b.evaluate(() => location.reload());
      await loads.past(`data held back, ${w}`, 'a page of the app', () => !!document.querySelector('.app .main .page'));
      for (const [name, hash, dataSel, cold] of WAITS) {
        if (!cold) {
          await b.evaluate(() => { location.hash = '#/settings'; });
          await sleep(300);
          await b.evaluate((x) => { location.hash = x; }, hash);
        }
        await sleep(700);
        const mid = await midLoad();
        await b.evaluate((k) => { window.__mid = k; }, mid.kept || {});
        is(`${w} ${name}, its data held 2 s: a skeleton is drawn`, true, mid.sk);
        is(`${w} ${name}: ...shown by now`, 'visible', mid.shown);
        is(`${w} ${name}: ...after a wait of its own, so a quick read never flashes one`, 'sk-show 0.18s', `${mid.name} ${mid.delay}`);
        is(`${w} ${name}: ...and no words where a shape fits`, false, mid.words);
        if (name === 'home') {
          // The pulse is motion, and is off for a reader who asked for less of it; the wait is not.
          // BOTH PREFERENCES ARE SET HERE, NEVER INHERITED: the first row used to read whatever the
          // machine's own setting was, and a macOS runner whose Chrome reported reduced motion read
          // the pulse as `none` at both widths, on a build that pulses (Chrome with
          // --force-prefers-reduced-motion reproduces it).
          const anim = () => b.evaluate(() => ['.main .sk .sk-bar', '.main .sk'].map((q) => { const e = document.querySelector(q); return e ? getComputedStyle(e).animationName : 'absent'; }).join(' '));
          await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
          is(`${w} the skeleton pulses`, 'skel sk-show', await anim());
          await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          is(`${w} ...and stands still under reduced motion, still waiting its 180 ms`, 'none sk-show', await anim());
          await b.call('Emulation.setEmulatedMedia', { features: [] });
        }
        // Twice over: the demo derives each project's rollup from its grid, one after the other, so a
        // held Search is a dozen seconds of reads that are one on a daemon.
        for (let i = 0; i < 2; i++) if (await until((sel) => !!document.querySelector(sel) && !document.querySelector('.main .sk:not(.sk-line)'), dataSel)) break;
        await sleep(150);
        const end = await landed(dataSel);
        is(`${w} ${name}: when the data lands the skeleton is gone`, false, end.sk);
        is(`${w} ${name}: ...nothing that was on the page has moved`, 'none moved', end.moved);
        is(`${w} ${name}: ...and the data stands where the skeleton stood`, true, mid.top != null && end.top != null && Math.abs(end.top - mid.top) <= 1 ? true : `${mid.top} to ${end.top} px`);
      }
      // GONE BACK TO, a screen paints what it last showed, and says how old it is, instead of a
      // skeleton of data it had ten seconds ago (usePoll's key, adapter.jsx keptReads).
      await b.evaluate(() => { location.hash = '#/settings'; });
      await sleep(300);
      await b.evaluate(() => { location.hash = '#/p/acme-api'; });
      await sleep(500);
      const back = await b.evaluate(() => ({ cards: document.querySelectorAll('.main .cards .card').length, sk: !!document.querySelector('.main .sk'), asOf: document.querySelector('.main .as-of')?.textContent || '' }));
      is(`${w} a project gone back to paints its last answer while the next is out`, true, back.cards > 0);
      is(`${w} ...with no skeleton`, false, back.sk);
      is(`${w} ...and dated`, true, /as of/.test(back.asOf));
      is(`${w} ...until the read lands, when the date goes`, true, !!(await until(() => !document.querySelector('.main .as-of') && document.querySelectorAll('.main .cards .card').length > 0)));

      // THE SESSION'S HEADER IS ITS FINAL SIZE BEFORE ITS CARD LANDS. Opened cold from its link (a
      // reload, so no grid is kept to paint the card from): the state, the branch, the PR and the
      // controls all come with the card, and the header used to be a name and "More" until it did,
      // then grew a row and pushed the tabs and the conversation down, 28 px at 390 wide. It also
      // said "No data" for the length of every load, which is a finding about a session and not a
      // way to say one is being read.
      //   IN EVERY STATE, because each state draws a different header. A working session's
      // Interrupt and Pause pushed More 97 px along when they landed, an idle lead has neither and
      // pulled it 82 px back, and at 390 a lead on `main` fitted its title on the line the shapes
      // had wrapped onto two, so its header shrank 28 px; a label and a schedule made it 5 px
      // taller; and on a desk, the line after the state went along with the state's word. [session,
      // fixture, what its header holds]
      const HEADS = [['api-fix', '', 'working: Interrupt and Pause'], ['master', '', 'an idle lead: no controls, a short title'],
                     ['types', '', 'a label and a schedule'], ['rate-limit', 'grid-degraded.json', 'parked: Resume'],
                     ['csv-export', 'grid-degraded.json', 'interrupted, the widest state']];
      //   The cards are held 1.5 s longer than the rest, as a slow grid holds them on a daemon: the
      // conversation answers first, with a state of its own, and until the card comes the header
      // has to go on being the card's shape rather than draw controls beside it.
      for (const [s, fx, what] of HEADS) {
        await b.evaluate(([x, f]) => { if (f) localStorage.setItem('gf.fixture', f); else localStorage.removeItem('gf.fixture');
          sessionStorage.setItem('gf.test.holdgrid', '1500'); location.hash = x; }, [`#/p/acme-api/s/${s}`, fx]);
        await sleep(200);
        await b.evaluate(() => location.reload());
        await loads.past(`session ${s}, its card held, ${w}`, 'the session\'s header', () => !!document.querySelector('.main .sess-head'));
        await sleep(700);
        const headNow = () => b.evaluate(() => {
          const top = (q) => { const e = document.querySelector(q); return e ? Math.round(e.getBoundingClientRect().top) : null; };
          const head = document.querySelector('.main .sess-head');
          const more = head.querySelector('.sess-tools .menu-wrap > .btn')?.getBoundingClientRect();
          return { shapes: head.querySelectorAll('.sk-ghost').length, words: /No data/.test(head.textContent), read: !head.querySelector('.sk-ghost'),
                   h: Math.round(head.getBoundingClientRect().height), under: `${top('.main .tabs')} ${top('.main .chat')}`,
                   more: more ? [Math.round(more.left), Math.round(more.top)] : null };
        });
        const hm = await headNow();
        // Every box the header has drawn by now, shapes aside, by where it stands. The ship counts
        // as its box (.fship): inside it the hull is the state's pose, and an interrupted one lists
        // 2 px (skin.css m-list), and while it sails it bobs a pixel on its own, card or no card.
        await b.evaluate(() => {
          const head = document.querySelector('.main .sess-head');
          const sails = (e) => { for (let x = e; x && x !== head; x = x.parentElement) if (x.getAnimations().some(a => a.effect?.target === x && a.playState === 'running')) return true; return false; };
          window.__head = [];
          for (const e of head.querySelectorAll('*')) {
            if (e.closest('.sk') || e.parentElement?.closest('.fship') || !e.getClientRects().length || sails(e)) continue;
            const r = e.getBoundingClientRect();
            window.__head.push([e, Math.round(r.left), Math.round(r.top), String(e.className?.baseVal ?? e.className ?? '').split(' ')[0] || e.tagName.toLowerCase()]);
          }
        });
        is(`${w} session ${s}, its card held 2 s: the header is not read yet`, false, hm.read);
        is(`${w} session ${s}: ...its state and controls are drawn as shapes`, true, hm.shapes >= 2 ? true : `${hm.shapes} shapes`);
        is(`${w} session ${s}: ...and it does not say "No data" of a session it has not read`, false, hm.words);
        // the conversation's answer is in, the card's is not
        await sleep(1700);
        is(`${w} session ${s}: ...and with the conversation in and the card not, it is still the shape, with no control beside it`,
          'shape', await b.evaluate(() => {
            const head = document.querySelector('.main .sess-head');
            if (!head.querySelector('.sk-ghost')) return 'the card came first';
            const real = [...head.querySelectorAll('.sess-tools .btn')].filter(e => !e.closest('.sk') && !e.closest('.menu-wrap')).map(e => e.textContent.trim());
            return real.length ? `drew ${real.join(', ')}` : head.querySelector('.sk-ghost') ? 'shape' : 'no shape';
          }));
        await until(() => !document.querySelector('.main .sess-head .sk-ghost'));
        await sleep(150);
        const he = await headNow();
        is(`${w} session ${s}: when the card lands the shapes are gone`, 0, he.shapes);
        is(`${w} session ${s} (${what}): ...the header is the height it was`, hm.h, he.h);
        is(`${w} session ${s} (${what}): ...the tabs and the conversation under it have not moved`, hm.under, he.under);
        is(`${w} session ${s} (${what}): ...and More stands where it stood`, 'still',
          !hm.more || !he.more ? 'no More' : hm.more[0] === he.more[0] && hm.more[1] === he.more[1] ? 'still'
            : `${he.more[0] - hm.more[0]} px across, ${he.more[1] - hm.more[1]} px down`);
        // ...and nor does anything else it had drawn. More is the one a thumb was on its way to, and
        // not the only thing that can stand after a word the card decides: the line of the branch
        // and the PR went 10 to 39 px along on a desk, once More had stopped moving, because the
        // state's word stood before it and "Interrupted" is wider than its shape.
        // ONE EXCEPTION, AND ONLY ALONG THE LINE: the state follows the name on the one row the
        // owner asked for, and a name too long for the row gives way to it (ui.css). So when the
        // card's word is wider or narrower than its shape, a CUT name is cut by that much more or
        // less and the state slides along by it, never down. A name that is whole holds the state
        // exactly where it stood, and everything else holds whatever the name does.
        is(`${w} session ${s} (${what}): ...and nothing else it had drawn has moved`, 'none moved', await b.evaluate(() => {
          const out = [];
          const h1 = document.querySelector('.main .sess-head h1'), cut = !!h1 && h1.scrollWidth > h1.clientWidth;
          for (const [e, x, y, what] of window.__head) {
            if (!e.isConnected || !e.getClientRects().length) continue;
            const r = e.getBoundingClientRect(), dx = Math.round(r.left) - x, dy = Math.round(r.top) - y;
            if (cut && Math.abs(dy) <= 1 && e.closest('.sess-meta')) continue;
            if (Math.abs(dx) > 1 || Math.abs(dy) > 1) out.push(`${what} ${dx} px across, ${dy} px down`);
          }
          return out.slice(0, 3).join(', ') || 'none moved';
        }));
      }
      await b.evaluate(() => { localStorage.removeItem('gf.fixture'); sessionStorage.removeItem('gf.test.holdgrid'); });
    }
    await b.evaluate(() => { sessionStorage.removeItem('gf.test.hold'); window.__holdMs = 0; });
    await b.viewport(390, 844);

    // ── the top bar holds still whatever the needs-you count does ──
    // The bar spaced its three parts between the edges, so a count arriving as a bare child
    // widened the right part and the logo slid ~9 px at 390. Each part is measured with no count
    // (grid-empty), a count (grid-degraded: 2 need you) and no count again, in both languages,
    // by reloading under each fleet: the menu, the logo and the slot the count stands in.
    for (const lang of ['en', 'es']) {
      const seen = [];
      for (const fx of ['grid-empty.json', 'grid-degraded.json', 'grid-empty.json']) {
        await b.evaluate(([f, l]) => { localStorage.setItem('gf.fixture', f); localStorage.setItem('gfw.lang', l); location.hash = '#/'; }, [fx, lang]);
        await sleep(200);
        await b.evaluate(() => location.reload());
        // The lock's way past it, BY THE WORDS TABLE, in both languages (BYPASS). Spelled out as
        // "without a passkey|sin llave", this wait outlived the words it named: once the button
        // read "Continue without it" it never came true, each pass spent its whole 15 s on it, and
        // the click landed late enough that nothing showed.
        await loads.past(`the top bar, ${lang}, ${fx}`, 'the top bar', () => !!document.querySelector('.topbar .brand'));
        await sleep(1200);
        seen.push(await b.evaluate(() => {
          const bar = document.querySelector('.topbar'), at = (e) => e ? Math.round(e.getBoundingClientRect().left * 10) / 10 : null;
          return { count: bar.querySelector('.badge.need')?.textContent || '', menu: at(bar.querySelector('.icon-btn')),
                   logo: at(bar.querySelector('.brand')), end: at(bar.querySelector('.topbar-end')) };
        }));
      }
      is(`390 top bar (${lang}): the count is there once, and gone again`, ['', '2', ''], seen.map(x => x.count));
      is(`390 top bar (${lang}): the logo stands where it stood when the count arrives and when it goes`, 'still',
        seen.every(x => x.logo === seen[0].logo) ? 'still' : seen.map(x => x.logo).join(' -> ') + ' px');
      is(`390 top bar (${lang}): ...and so do the menu button and the end of the bar`, 'still',
        seen.every(x => x.menu === seen[0].menu && x.end === seen[0].end) ? 'still' : seen.map(x => `${x.menu}/${x.end}`).join(' -> '));
    }
    // the language lives in memory until a reload: put the page back in the one the rows after this expect
    await b.evaluate(() => { localStorage.removeItem('gf.fixture'); localStorage.removeItem('gfw.lang'); location.hash = '#/'; });
    await sleep(200);
    await b.evaluate(() => location.reload());
    await loads.past('the language put back', 'the top bar', () => !!document.querySelector('.topbar .brand'));

    // ── a page nobody is looking at asks nothing, and asks once when it is looked at again ──
    // REALLY hidden: a second tab is opened in front of this one, which is what the app switcher
    // does to it (document.hidden is true; nothing is stubbed). Thirty seconds of reads are
    // counted on the session screen, the one with the most timers, then the tab is closed and the
    // page is in front again. Settings' paired machines are read every 15 s, so a read of them in
    // the first second back is the catch-up and not the interval happening to come round.
    //   THE CATCH-UP IS TIMED FROM THE MOMENT THE PAGE IS SHOWN, not counted over a second: an
    // interval that was due while the page was hidden comes round within a second of its return
    // anyway (Chrome aligns a hidden page's timers to the second), so "a read in the first second"
    // was green on a client with no catch-up at all. A read made BY the return is made in the
    // same task as the event; one made by a timer is hundreds of milliseconds behind it.
    const countReads = (re) => b.evaluate((r) => (window.__seen || []).filter(x => new RegExp(r).test(x[1])).length, re);
    await b.evaluate(() => {
      const f1 = window.fetch; window.__seen = [];
      window.fetch = (u, o) => { window.__seen.push([performance.now(), String((u && u.url) || u)]); return f1(u, o); };
      document.addEventListener('visibilitychange', () => { if (!document.hidden) window.__shownAt = performance.now(); }, true);
      // One thing asked of the assistant and not answered yet, in a session no screen here shows:
      // its list is read on a timer of its own, and that one went on behind another tab. A read is
      // use, so with one task open the phone's sign-in never ran out.
      localStorage.setItem('gf.tasks', JSON.stringify([{ id: 'away1', at: Date.now() / 1000 | 0, from: Date.now() / 1000 | 0, title: 'tidy the docs', text: 'tidy the docs',
        project: 'acme-api', session: 'docs-pass', options: [], status: 'sent', replies: [], live: '' }]));
      location.hash = '#/p/acme-api/s/api-fix';
    });
    await until(() => !!document.querySelector('.main .chat .msg:not(.skel)'));
    await sleep(6000);
    const awake = await countReads('fixtures/');
    is('a session in front reads as it goes', true, awake >= 2 ? true : `${awake} reads in 6 s`);
    const followed = await countReads('session-acme-api-docs-pass');
    is('...and so does the assistant, for a task that is still open', true, followed >= 1 ? true : `${followed} reads of its session in 6 s`);
    for (const [name, hash] of [['a session', '#/p/acme-api/s/api-fix'], ['settings', '#/settings']]) {
      await b.evaluate((x) => { location.hash = x; }, hash);
      await sleep(2500);
      const tab = await b.newTab();
      await sleep(500);
      is(`${name}, with another tab in front, is hidden`, 'hidden', await b.evaluate(() => document.visibilityState));
      await b.evaluate(() => { window.__seen = []; window.__shownAt = 0; });
      await sleep(30000);
      const quiet = await countReads('fixtures/');
      is(`${name}: ...and reads nothing in 30 s`, 0, quiet);
      await b.call('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
      await until(() => document.visibilityState === 'visible' && window.__shownAt > 0);
      await sleep(1500);
      const gap = await b.evaluate(() => { const f = (window.__seen || []).find(x => /fixtures\/projects/.test(x[1])); return f ? Math.round(f[0] - window.__shownAt) : null; });
      is(`${name}: shown again, the fleet is read at once, not when its interval next comes round`, true, gap != null && gap < 250 ? true : `${gap} ms after it was shown`);
      // one for each thing on the page that reads the fleet (the app's own poll, and Settings' list)
      const burst = await countReads('fixtures/projects');
      is(`${name}: ...once each, not a burst`, true, burst >= 1 && burst <= 2 ? true : `${burst} reads of the fleet in 1.5 s`);
    }
    await b.evaluate(() => localStorage.removeItem('gf.tasks'));

    // ── a chat that talks: the ▶ on every message, and speak mode in the composer ──
    // The voice and the ear are the stubs above. The session is one the fixture has no transcript
    // for, so its messages come from a fetch answer this block controls, and a reply can "arrive".
    {
      const { speakable, speechChunks } = await import(new URL('../../web/ui/speakable.js', import.meta.url).href);
      const { EN } = await import(new URL('../../web/ui/speakable.js', import.meta.url).href);
      const spoken = (md) => speechChunks(speakable(md, EN)).join(' ');
      const nowS = Math.floor(Date.now() / 1000);
      const A1 = 'Pinned `retry.ts` and added **429** handling.', U1 = 'Please check the backoff.';
      await b.viewport(390, 844);
      await b.evaluate((a1, u1, n) => {
        window.__types = [{ ts: n - 300, role: 'user', text: u1 }, { ts: n - 200, role: 'assistant', text: a1 }];
        if (!window.__realFetch) {
          window.__realFetch = window.fetch;
          window.fetch = (u, o) => String(u).includes('session-acme-api-types.json')
            ? Promise.resolve(new Response(JSON.stringify({ project: 'acme-api', session: 'types', agent: 'claude', status: 'ready', total: window.__types.length, messages: window.__types }), { status: 200 }))
            : window.__realFetch(u, o);
        }
        location.hash = '#/p/acme-api/s/types';
      }, A1, U1, nowS);
      is('a chat with two messages is drawn', 2, await until(() => { const n = document.querySelectorAll('.chat .msg').length; return n === 2 ? n : 0; }));
      const bubbles = () => b.evaluate(() => [...document.querySelectorAll('.chat .msg')].map(m => { const r = m.querySelector('.read-btn'); return { me: m.classList.contains('me'), label: r && r.getAttribute('aria-label'), top: Math.round(m.getBoundingClientRect().top) }; }));
      const before = await bubbles();
      is('every message has a ▶, named for a screen reader: the person\'s and the agent\'s', 'true:Read aloud,false:Read aloud',
         before.map(x => `${x.me}:${x.label}`).join(','));
      const said = () => b.evaluate(() => window.__said.filter(x => x.trim()));
      const press = (i) => b.evaluate((k) => document.querySelectorAll('.chat .msg .read-btn')[k].click(), i);
      await press(1);
      is('pressing it speaks what speakable() makes of the message', spoken(A1), (await said()).join(' '));
      is('...which is not the markdown as written', true, spoken(A1) !== A1 && !/\*\*/.test(spoken(A1)));
      const during = await b.evaluate(() => [...document.querySelectorAll('.chat .msg .read-btn')].map(x => `${x.getAttribute('aria-label')}/${x.getAttribute('aria-pressed')}`).join(','));
      is('...and its button says Stop, and the other still says Read aloud', 'Read aloud/false,Stop reading/true', during);
      is('...with no message moving', JSON.stringify(before.map(x => x.top)), JSON.stringify((await bubbles()).map(x => x.top)));
      const cStop = await b.evaluate(() => window.__cancels);
      await press(1);
      is('a second press stops it: the voice is cancelled', true, (await b.evaluate(() => window.__cancels)) > cStop);
      is('...and the button is back to Read aloud', 'Read aloud/false,Read aloud/false',
         await b.evaluate(() => [...document.querySelectorAll('.chat .msg .read-btn')].map(x => `${x.getAttribute('aria-label')}/${x.getAttribute('aria-pressed')}`).join(',')));
      await press(1); await press(0);
      is('only one message plays at a time: the second press replaces the first', 'Read aloud/false,Stop reading/true'.split(',').reverse().join(','),
         await b.evaluate(() => [...document.querySelectorAll('.chat .msg .read-btn')].map(x => `${x.getAttribute('aria-label')}/${x.getAttribute('aria-pressed')}`).join(',')));
      is('...and the person\'s own words were spoken', true, (await said()).pop() === spoken(U1));
      // Leaving the session stops it.
      const c0 = await b.evaluate(() => window.__cancels);
      await b.evaluate(() => { location.hash = '#/'; });
      await sleep(500);
      is('leaving the session stops a message that is playing', true, (await b.evaluate(() => window.__cancels)) > c0);

      // ── speak mode: listen → send → (the turn ends) → speak → listen ──
      const sends = () => b.evaluate(async () => (await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'fleet_send' && r.args.session === 'types').map(r => r.args.prompt));
      const reply = (text) => b.evaluate(async (tx, n) => {
        window.__types = [...window.__types, { ts: n, role: 'assistant', text: tx }];
        await (await import('./api.js')).verb('fleet_resume', { project: 'acme-api', session: 'types' });
      }, text, Math.floor(Date.now() / 1000) + 5);
      const open = async () => { await b.evaluate(() => { location.hash = '#/p/acme-api/s/types'; }); await until(() => !!document.querySelector('.composer .mic-btn')); };
      // Speak mode is "Voice mode" in the session's More now (the mic records a voice note,
      // voice-note.mjs); while it is on, the mic is its off switch and says so.
      const more = async () => { await b.evaluate(() => document.querySelector('.sess-head .more-btn')?.click()); return until(() => document.querySelector('.menu .voice-mode')?.textContent.trim()); };
      const voiceMode = async () => { await more(); await b.evaluate(() => document.querySelector('.menu .voice-mode')?.click()); };
      const micLabel = () => b.evaluate(() => document.querySelector('.composer .mic-btn')?.getAttribute('aria-label'));
      await open();
      is('no page error in the chat so far', '', errors.join(' | '));
      is('the session\'s More offers speak mode, named', 'Voice mode', await more());
      await b.evaluate(() => { window.__heard = 'run the tests'; window.__said.length = 0; document.querySelector('.menu .voice-mode').click(); });
      // Fixture mode has no machine that hears, which is exactly the case the sheet is for: it says so
      // before anything listens, and the device's dictation is the person's choice from it.
      const vsheet = await until(() => { const m = document.querySelector('.scrim > .modal .voice-setup'); return m ? m.closest('.modal').querySelector('header h2').textContent : null; });
      is('the machine cannot hear: a sheet says so, naming the machine', 'Voice isn’t set up on laptop', vsheet);
      is('...before anything listened', 0, await b.evaluate(() => window.__rec.starts));
      is('...and it offers the device\'s dictation', true, await b.evaluate(() => {
        const x = [...document.querySelectorAll('.voice-setup footer button')].find(n => /dictation/.test(n.textContent));
        if (x) x.click();
        return !!x;
      }));
      is('...turned on, it listens (the ear was opened)', true, !!(await until(() => window.__rec.starts >= 1)));
      // Waited for: the sheet leaves by a path of its own, and the ear can be open before it has gone.
      is('...and the sheet is gone', false, !(await until(() => !document.querySelector('.voice-setup'))));
      is('...and says so', 'Turn voice mode off', await micLabel());
      is('the transcript is sent to the session', true, !!(await until(async () => (await (await import('./api.js')).getAudit()).rows.some(r => r.verb === 'fleet_send' && r.args.session === 'types'))));
      is('...as it was heard, marked as spoken', '(spoken) run the tests', (await sends())[0]);
      await sleep(1500);
      is('...and nothing is read while the turn is still going', 0, (await said()).length);
      const R1 = 'All done: **the tests pass**.';
      await reply(R1);
      is('when the turn ends the reply is read aloud, through speakable()', spoken(R1), await (async () => { await until(() => window.__said.some(x => x.trim())); return (await said()).join(' '); })());
      is('...and the ear is not open while it speaks', 1, await b.evaluate(() => window.__rec.starts));
      await b.evaluate(() => { window.__heard = ''; window.__finish(); });
      is('...then it listens again', true, !!(await until(() => window.__rec.starts >= 2)));
      await sleep(900);
      is('a silence is never sent as a message', 1, (await sends()).length);
      is('...and ends speak mode, rather than listening to nothing for good', 'Voice note: hold to record', await micLabel());
      // The toggle turns it off by hand.
      await b.evaluate(() => { window.__heard = 'later'; window.__n0 = window.__rec.starts; });
      await voiceMode();
      await sleep(100);
      await b.evaluate(() => document.querySelector('.composer .mic-btn').click());
      await sleep(900);
      is('the toggle turns it off, and what was said after is not sent', 1, (await sends()).length);
      is('...the ear is let go', true, (await b.evaluate(() => window.__rec.aborts)) >= 1);
      // Leaving the screen while it speaks stops the voice and the loop.
      await b.evaluate(() => { window.__heard = 'one more'; window.__said.length = 0; });
      await voiceMode();
      await until(async () => (await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'fleet_send' && r.args.session === 'types').length >= 2);
      await reply('Second answer.');
      await until(() => window.__said.some(x => x.trim()));
      const c1 = await b.evaluate(() => ({ cancels: window.__cancels, starts: window.__rec.starts }));
      await b.evaluate(() => { location.hash = '#/'; });
      await sleep(900);
      const c2 = await b.evaluate(() => ({ cancels: window.__cancels, starts: window.__rec.starts }));
      is('leaving the screen while it speaks stops the voice', true, c2.cancels > c1.cancels);
      is('...and it does not listen again afterwards', c1.starts, c2.starts);
    }

    // ── one answer to "is this run done": the client's state against the server's ──
    // The phone works a recorded run's state out the moment a verdict is tapped (and fixture mode
    // never asks a server at all), so web/api.js's copy must say what lib/shots.mjs says, which is
    // what `fleet-shots --check` and the list are built from. Compared case by case: two spellings
    // of one rule are a rule that drifts, and the drift would read as a review that will not close.
    const { runState } = await import(new URL('../../lib/shots.mjs', import.meta.url).href);
    const rec = { video: 'flow.mp4', steps: [{ n: 1 }, { n: 2 }, { n: 3, notes: ['GET /x answered 404'] }] };
    const still = { steps: [{ n: 1 }, { n: 2 }, { n: 3, notes: ['expected text not on the page: Ok'] }] };
    const CASES = [
      [rec, {}], [rec, { flow: { v: 'approve' } }], [rec, { flow: { v: 'approve' }, chapters: { 3: 'fine' } }],
      [rec, { flow: { v: 'reject', note: 'no' } }], [rec, { flow: { v: 'approve' }, chapters: { 3: '  ' } }],
      [still, {}], [still, { 1: { v: 'ok' } }], [still, { 1: { v: 'ok' }, 2: { v: 'ok' }, 3: { v: 'ok' } }],
      [still, { 1: { v: 'ok' }, 2: { v: 'ok' }, 3: { v: 'ok', note: 'why' } }], [still, { 2: { v: 'problem' } }],
      [still, { 1: { v: 'skip' }, 2: { v: 'ok' }, 3: { v: 'skip', note: 'later' } }],
    ];
    const client = await b.evaluate(async (cases) => {
      const api = await import(location.origin + '/api.js');
      return cases.map(([m, v]) => api.shotsState(m, v));
    }, CASES);
    const server = CASES.map(([m, v]) => runState(m, v));
    is('the phone\'s run state matches the server\'s, case by case', JSON.stringify(server), JSON.stringify(client));
    is('...and the cases are not all one answer', true, new Set(server.map(s => JSON.stringify(s))).size >= 3);
    await requestArrivals({ b, is, go: async () => {
      await b.evaluate(() => { location.hash = '#/p/acme-api/s/api-fix'; });
      await until(() => !!document.querySelector('.composer'));
    } });
    await requestTyping({ b, is });
    await sendScroll({ b, is });
    // The chat checks start where --chat-only starts them: on a page whose Assistant moves no one.
    // requestArrivals leaves it pointed at acme-api, and it follows a session that starts working,
    // so a row's own send pulled the page back to that session a second after the row had moved
    // on: the ship's slot read -2 (no idle slot on a page showing the ship), and a held mic found
    // no strip. Its follow is read once, at load, so it is switched off and the page loaded again.
    // Signed in again the way voice-note.mjs's fresh load is: the app's shell can draw before its
    // passkey card does, so a shell is not a page signed in (on macOS CI the chat checks opened
    // their session behind the card and found no box).
    // PHONE_CPU_THROTTLE=<rate> runs the chat checks on a slower machine (CDP's CPU throttling),
    // as a CI runner is: what passed here and failed there did so on time.
    if (Number(process.env.PHONE_CPU_THROTTLE) > 1) await b.call('Emulation.setCPUThrottlingRate', { rate: Number(process.env.PHONE_CPU_THROTTLE) });
    // PHONE_NET_LATENCY=<ms> slows the network for the reload: the lock draws its language buttons
    // at once and its "without a passkey" only after it has probed the server, so a wait that took
    // any button on the card for a card ready to pass clicked nothing (macOS CI, by a race).
    const lat = Number(process.env.PHONE_NET_LATENCY) || 0;
    if (lat) await b.call('Network.enable').then(() => b.call('Network.emulateNetworkConditions', { offline: false, latency: lat, downloadThroughput: -1, uploadThroughput: -1 }));
    await b.evaluate(() => { localStorage.setItem('gfw.follow', 'false'); location.reload(); }).catch(() => {});
    await loads.past('the chat checks', 'the app with no lock over it', () => !!document.querySelector('.app') && !document.querySelector('.auth-card'));
    if (lat) await b.call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    // What the chat checks stand on, said by name: on macOS CI they once found no box, no chat and
    // no slot on any session, which no late bubble explains, and a run that only says so in a
    // dozen rows about bubbles does not say where it was.
    is('the chat checks start on the app, signed in', 'app', await b.evaluate(() => document.querySelector('.auth-card')
      ? 'lock: ' + [...document.querySelectorAll('.auth-card button')].map(x => x.textContent.trim()).join(' / ')
      : document.querySelector('.app') ? 'app' : `nothing drawn at ${location.hash}`));
    await chatSend({ b, is });
    await voiceNote({ b, is, loads });
    await chatAttach({ b, is, loads });
    if (Number(process.env.PHONE_CPU_THROTTLE) > 1) await b.call('Emulation.setCPUThrottlingRate', { rate: 1 });
    is('no page error, anywhere on the way', '', errors.join(' | '));
    // After the row above: one of these pages throws on purpose.
    await reloadsCheck({ b, is, waits, button: BYPASS, base: srv.base });
    }
  }
} catch (e) {
  is('phone-check ran to the end', '', String((e && e.stack) || e).split('\n').slice(0, 2).join(' '));
} finally {
  try { await b?.close(); } catch {}
  try { srv?.close(); } catch {}
}
// Not in --fit-only: that is its own group, and the stacks are the main run's to report.
if (!served && !fitOnly && !sendOnly && !chatOnly && !attachOnly && !reloadsOnly && !rows.some(r => r.includes('no chrome'))) {
  try { rows.push(...await stackChecks(), ...await realStackChecks()); }
  catch (e) { is('stack checks ran to the end', '', String(e.stack || e).split('\n').slice(0, 2).join(' ')); }
}
console.log(rows.join('\n'));
// Not a row (it has no separator): test/run.sh prints it as it is, green or not.
if (loads && !arrivalOnly && !typingOnly && !fitOnly && !sendOnly && !chatOnly && !attachOnly && !reloadsOnly) console.log(loads.line());
process.exit(0);
