// ANSWERING ONE MESSAGE (web/ui/reply.js, session.jsx Chat and SessionView). Two halves, one row
// per line, name \x1f want \x1f got:
//
//   1. THE FORMAT, from the module the chat sends with. What the agent is sent is the quote in
//      front of the owner's words, in the owner's language, written out here in full so the
//      module cannot drift from it and still pass; it reads back as the same three parts in both
//      languages, for the agent's message and the owner's own; a message that only LOOKS like one
//      (opening with a quote mark, a ">", a «, or a lead phrase with no blank line) is not read as
//      one; and a long quote is cut at a word, never inside one, with "…".
//   2. THE SCREEN, the real client in a real browser over web/fixtures, in a ghost's chat and a
//      lead's, at 390 and 360 with touch and at 1280, in English and Spanish. A phone: a vertical
//      drag over a message and a swipe from the screen's left edge start nothing; a swipe to the
//      right drags the message and brings the reply arrow up behind it, and let go past the mark
//      it starts the reply; with no hover there, no message shows its Reply button; and a swipe
//      that comes down while the chat still coasts from a flick starts all the same (n/a, saying
//      why, on a machine where no touch of six lands on a coast). A desk, in a
//      Chrome of its own with a mouse: the Reply button shows on the hovered message and on no other,
//      and focus plus Enter starts the reply, Esc lets it go. Then the strip over the box says
//      whose message and its start; what is sent is exactly the format of half 1; the strip goes;
//      the message as sent carries the card, and the card takes the chat back to the original and
//      lights it. A reply to the owner's own reply quotes its words, never the quote in front of
//      them.
//
// The fixtures are read for what they say rather than restated here.
//
// argv: [web dir] [shots dir]. With a shots dir, it photographs each screen it checks.
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
import { setLangSource } from '../../web/ui/i18n.js';
import { withReply, parseReply, cutQuote, plainOf, quotes, QUOTE_MAX } from '../../web/ui/reply.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
// Not applicable, and why: never a pass, and the run names it at its end (test/run.sh, na).
const na = (n, why) => rows.push(['#NA', n, String(why).replace(/[\x1f\n]/g, ' ')].join('\x1f'));
const W = { en, es };

// ── 1. the format ─────────────────────────────────────────────────────────────────────────────
// Written out by hand: the words the agent reads, as the brief gave them.
const SENT = {
  en: { ai: 'Replying to your message: "Two things, both small."\n\nYes, book it.',
        me: 'Replying to my message: "anything blocked on me?"\n\nYes, book it.' },
  es: { ai: 'Respondiendo a tu mensaje: "Two things, both small."\n\nYes, book it.',
        me: 'Respondiendo a mi mensaje: "anything blocked on me?"\n\nYes, book it.' },
};
for (const lang of ['en', 'es']) {
  setLangSource(() => lang);
  is(`${lang}: the prompt sent is the quote of the agent's message, a blank line, then the words`, SENT[lang].ai,
     withReply({ who: 'ai', quote: 'Two things, both small.' }, 'Yes, book it.'));
  is(`${lang}: ...and of the owner's own, as "my message"`, SENT[lang].me,
     withReply({ who: 'me', quote: 'anything blocked on me?' }, '  Yes, book it.\n'));
  // Round trips: each side, a body of several lines, a body that itself opens with a quote mark or
  // a ">", and a quote holding quote marks of its own.
  const cases = [
    { who: 'ai', quote: 'Two things, both small.', body: 'Yes, book it.' },
    { who: 'me', quote: 'which workers are free? put the retry work on one', body: 'And the docs pass after it.\n\n- one\n- two' },
    { who: 'ai', quote: 'Dispatched the retry work to api-fix.', body: '"Watching" is fine.\n> and this line is mine' },
    { who: 'me', quote: 'Will it rain on Saturday? The venue is "outdoors", mostly', body: 'Never mind.' },
  ];
  is(`${lang}: the format reads back as who, the quote and the words, for both sides`, cases,
     cases.map(c => parseReply(withReply(c, c.body))));
}
setLangSource(() => 'en');
is('a reply written in one language is read back in the other', [{ who: 'ai', quote: 'Two things, both small.', body: 'Yes, book it.' }, { who: 'me', quote: 'anything blocked on me?', body: 'Yes, book it.' }],
   [parseReply(SENT.es.ai), parseReply(SENT.en.me)]);
// What the owner may type that is NOT a reply, however much it looks like one.
const TYPED = [
  '"Two things, both small."\n\nYes, book it.',
  '> Two things, both small.\n\nYes, book it.',
  '>Replying to your message: "Two things, both small."\n\nYes, book it.',
  '«Two things, both small.»\n\nYes, book it.',
  '"Replying to your message: "Two things, both small."\n\nYes, book it."',
  ' Replying to your message: "Two things, both small."\n\nYes, book it.',
  'Replying to your message: "Two things, both small." Yes, book it.',
  'Replying to your message: "Two things, both small."\nYes, book it.',
  'Replying to your message: "Two things, both small."\n\n',
  'Replying to your message: ""\n\nYes, book it.',
  'Replying to their message: "Two things, both small."\n\nYes, book it.',
];
is('a typed message opening with a quote mark, a ">" or a «, or a lead phrase not in the format, is not a reply',
   TYPED.map(() => null), TYPED.map(parseReply));
// Long: 70 words of 4 to 9 letters, so a cut that ignores words lands inside one.
const LONG = Array.from({ length: 70 }, (_, i) => ['retry', 'backoff', 'worktree', 'docs', 'invoice', 'venue', 'Saturday', 'pages', 'limits'][i % 9]).join(' ');
const cut = cutQuote(LONG);
const head = cut.slice(0, -1);
is(`a long quote is cut at a word: at most ${QUOTE_MAX} characters with its "…", and the original goes on with a space`,
   [true, true, true, ' '], [LONG.length > QUOTE_MAX, cut.length <= QUOTE_MAX, cut.endsWith('…') && LONG.startsWith(head), LONG[head.length]]);
is('...and the words it keeps end on a whole word', true, LONG.split(' ').includes(head.split(' ').at(-1)));
is('...cut once: a quote already cut comes back as it is', cut, cutQuote(cut));
is('...and a reply to a long message carries the cut quote, which still names the original', [cut, true],
   [parseReply(withReply({ who: 'ai', quote: LONG }, 'ok'))?.quote, quotes(cut, LONG)]);
is('one long word with no space to cut at is cut where it reaches the limit', [QUOTE_MAX, true],
   [cutQuote('x'.repeat(500)).length, cutQuote('x'.repeat(500)).endsWith('…')]);
is('a quote is one line, its markdown gone', 'Two things, both small. The venue wants a head count by Friday.',
   cutQuote(plainOf({ role: 'assistant', text: 'Two things, both small.\n\n**The venue** wants a head count by *Friday*.' })));
is("the owner's own reply is quoted by its words, never by the quote in front of them", 'Yes, book it.',
   plainOf({ role: 'user', text: SENT.en.ai }));

// ── 2. the screen ─────────────────────────────────────────────────────────────────────────────
const fx = (n) => JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', n), 'utf8'));
const CHATS = [
  { tag: 'ghost', hash: '/ghosts/steady-heron', file: 'session-ghosts-steady-heron.json', author: fx('ghosts.json').ghosts.find(g => g.slug === 'steady-heron').name },
  { tag: 'session', hash: '/p/acme-api/s/master', file: 'session-acme-api-master.json', author: 'Claude' },
];
const TYPE = { en: 'Yes, book it.', es: 'Sí, resérvalo.' };
// What the agent must be sent, spelled here rather than asked of reply.js: a module that dropped
// the quote would otherwise agree with itself about it.
const LEAD = { en: { ai: 'Replying to your message', me: 'Replying to my message' }, es: { ai: 'Respondiendo a tu mensaje', me: 'Respondiendo a mi mensaje' } };
const byHand = (lang, who, quote, body) => `${LEAD[lang][who]}: "${quote}"\n\n${body}`;
const THANKS = { en: 'Thanks.', es: 'Gracias.' };
const srv = await serveDir(WEB);
// ONE CHROME PER DEVICE: the phones, then a desk launched as a desk, with its mouse declared. One
// browser switched from touch to desk was read as a phone at the desk on a Linux runner. The
// runner has no pointing device, so headless Chrome there starts at (hover: none) and
// (pointer: none). Touch emulation turned off goes back to that, not to a mouse, and the Reply
// button, which a hover shows, never showed: four red rows on Linux and none on a Mac, where it
// goes back to fine. The CSS is right as it stands, since a desk with a mouse reports hover.
// CDP's Emulation.setEmulatedMedia takes `hover` and `pointer` without an error and changes
// neither, measured. The launch switch is what sets them. Given two, Chrome takes the last, which
// is how a Mac plays the runner: the no-pointer switch first, then this one.
const MOUSE = '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2';
let browser, csp = [];
async function device(phone) {
  if (browser) { csp.push(...(browser.cspViolations ? browser.cspViolations() : [])); await browser.close(); browser = null; }
  browser = await wholeApp(launch(phone ? { width: 390, height: 844, scale: 1, mobile: true } : { width: 1280, height: 800, scale: 1, mobile: false, args: [MOUSE] }));
  await browser.call('Network.enable'); await browser.call('Network.setBypassServiceWorker', { bypass: true });
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // Fixture mode, and a record of every row that began a swipe, whatever happens to it after.
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.port === '${new URL(srv.base).port}') {
      localStorage.setItem('gf.base', 'fixtures');
      window.__swiped = 0;
      new MutationObserver((ms) => { for (const m of ms) if (m.target.getAttribute && m.target.getAttribute('data-swipe') === 'on') window.__swiped++; })
        .observe(document, { subtree: true, attributes: true, attributeFilter: ['data-swipe'] });
    }` });
  // A desk never has touch turned on, so it is never turned off.
  if (phone) await browser.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
}
try {
  await device(true);
} catch (e) {
  if (/no chrome/.test(String(e && e.message))) { console.log(['#SKIP', 'chat reply drawn', 'no chrome to render it in'].join('\x1f')); process.stdout.write(rows.join('\n') + '\n'); process.exit(0); }
  throw e;
}
try {
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const until = async (fn, n = 60, arg) => { for (let i = 0; i < n; i++) { if (await browser.evaluate(fn, arg)) return true; await sleep(100); } return false; };
  const open = async (hash, lang) => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank` });
    await until(() => document.readyState === 'complete');
    await browser.evaluate((l) => { for (const k of Object.keys(localStorage)) if (k !== 'gf.base') localStorage.removeItem(k); localStorage.setItem('gfw.lang', l); localStorage.setItem('gf.claudeSignin.offered', '1'); }, lang);
    await browser.call('Page.navigate', { url: `${srv.base}/#${hash}` });
    await sleep(300);
    await until(() => {
      const b = [...document.querySelectorAll('.auth-card button')].find(b => /^(continue without|continuar sin)/i.test(b.textContent.trim())); if (b) b.click();
      return !!document.querySelector('.chat .msg.ai');
    }, 100);
    await sleep(300);
  };
  // A row of the chat, found by the start of its words as drawn.
  const KEY = 18;
  const keyOf = (s) => String(s).replace(/[*_`#>]|^\s*\d+\.\s/gm, '').replace(/\s+/g, '').slice(0, KEY);
  const rowOf = (key, mine = false) => browser.evaluate((k, n, me) => {
    const kf = (s) => String(s).replace(/[*_`#>]|^\s*\d+\.\s/gm, '').replace(/\s+/g, '').slice(0, n);
    const r = [...document.querySelectorAll(`.chat > .msg.${me ? 'me' : 'ai'}[data-k]`)].find(x => kf(x.querySelector('.bubble > :not(.quote)')?.textContent || '') === k);
    if (!r) return null;
    const box = r.parentElement.getBoundingClientRect(), b = r.querySelector('.bubble').getBoundingClientRect(), x = r.getBoundingClientRect();
    return { k: r.dataset.k, left: x.left, top: x.top, bottom: x.bottom, bx: b.left + b.width / 2, by: b.top + Math.min(b.height / 2, 40),
      seen: x.top >= box.top - 1 && x.top < box.bottom - 40, boxTop: box.top, boxBottom: box.bottom };
  }, key, KEY, mine);
  const centre = (k) => browser.evaluate((k) => {
    const box = document.querySelector('.chat'), r = [...box.children].find(c => c.dataset.k === k);
    box.scrollTop += r.getBoundingClientRect().top - box.getBoundingClientRect().top - Math.max(16, (box.clientHeight - Math.min(r.offsetHeight, box.clientHeight * 0.6)) / 2);
    box.dispatchEvent(new Event('scroll'));
  }, k);
  const strip = () => browser.evaluate(() => {
    const s = document.querySelector('.composer .reply-strip'); if (!s) return null;
    const t = document.querySelector('.composer textarea');
    const q = s.querySelector('.quote-text');
    return { who: s.querySelector('.quote-who')?.textContent || '', quote: q?.textContent || '', oneLine: q ? Math.round(q.getBoundingClientRect().height) <= Math.ceil(parseFloat(getComputedStyle(q).lineHeight)) : null,
      x: s.querySelector('.reply-x')?.getAttribute('aria-label') || '', described: !!t && !!document.getElementById(t.getAttribute('aria-describedby') || '-')?.closest('.reply-strip'),
      focused: document.activeElement === t };
  });
  const sent = async () => {
    await sleep(300);
    return browser.evaluate(async () => (await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'fleet_send').map(r => r.args.prompt).at(-1) ?? null);
  };
  const type = async (text) => {
    await browser.evaluate(() => document.querySelector('.composer textarea').focus());
    await browser.call('Input.insertText', { text });
    await sleep(80);
  };
  const send = () => browser.evaluate(() => document.querySelector('.composer button[type=submit]').click());
  // A touch event, at the moment it is sent unless it says when it happened (seconds since the epoch).
  const touch = (type, x, y, when) => browser.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(x), y: Math.round(y) }], ...(when ? { timestamp: when } : {}) });
  // A finger from (x, y) along (dx, dy), in steps; let go unless `hold`.
  const drag = async (x, y, dx, dy, { hold = false, steps = 8 } = {}) => {
    await touch('touchStart', x, y); await sleep(30);
    for (let i = 1; i <= steps; i++) { await touch('touchMove', x + dx * i / steps, y + dy * i / steps); await sleep(16); }
    if (!hold) { await touch('touchEnd', 0, 0); await settled(); }
  };
  const swipedRows = () => browser.evaluate(() => { const n = window.__swiped; window.__swiped = 0; return n; });
  // THE CHAT AT REST, in the browser's word: three frames in a row drawn at the same scroll. A flick
  // coasts on after the finger lifts, and goes on moving the chat after a script has set its scroll
  // (measured: 40ms past one), so a position read while it coasts is not where the message is when
  // the next finger comes down. A fixed pause was a guess at how long that takes, and on a slow
  // runner the guess lost: the partial swipe landed on a chat still moving, and nothing started.
  const settled = () => browser.evaluate(() => new Promise((done) => {
    const box = document.querySelector('.chat'), t0 = performance.now();
    if (!box) { done(false); return; }
    let last = box.scrollTop, same = 0;
    const step = () => {
      const y = box.scrollTop; same = y === last ? same + 1 : 0; last = y;
      if (same >= 3 || performance.now() - t0 > 4000) done(same >= 3); else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }));
  const frames = (n) => browser.evaluate((n) => new Promise((done) => { const f = () => (--n <= 0 ? done(true) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  const cueOf = (k) => browser.evaluate((k) => {
    const c = document.querySelector('.chat > .reply-cue'), r = [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k);
    const cr = c.getBoundingClientRect(), rr = r.getBoundingClientRect();
    return { shown: Number(getComputedStyle(c).opacity) > 0.2, armed: c.hasAttribute('data-armed'), moved: Math.round(new DOMMatrix(getComputedStyle(r).transform).m41),
      behind: cr.right <= rr.left + 2 && cr.left >= r.parentElement.getBoundingClientRect().left - 1, level: cr.top >= rr.top - 2 && cr.bottom <= rr.bottom + 2 };
  }, k);
  const btnOf = (k) => browser.evaluate((k) => {
    const r = [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k), b = r && r.querySelector('.who .reply-btn');
    return b ? { shown: Number(getComputedStyle(b).opacity) > 0.9, name: b.getAttribute('aria-label') } : null;
  }, k);

  for (const [width, height] of [[390, 844], [360, 780], [1280, 800]]) {
    const phone = width < 900;
    if (!phone) {
      await device(false);
      // Said here, so a desk that comes up as a phone is named as that, not as four hover rows.
      is('the desk is a desk: a mouse, so (hover: hover) and (pointer: fine)', [true, true],
         await browser.evaluate(() => [matchMedia('(hover: hover)').matches, matchMedia('(pointer: fine)').matches]));
    }
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
    for (const lang of ['en', 'es']) {
      const L = W[lang];
      setLangSource(() => lang);
      for (const chat of CHATS) {
        const tag = `${width} ${lang} ${chat.tag}`, name = `${width}-${lang}-${chat.tag}`;
        // A step that finds nothing to press is a red row, never a crash that hides the rest.
        try {
        await open(chat.hash, lang);
        // The agent's first answer: the one a reply most often goes back to, and the one furthest
        // from the box, so the card has somewhere to take the chat.
        const orig = fx(chat.file).messages.find(m => m.role === 'assistant');
        const quote = cutQuote(plainOf(orig));
        let row = await rowOf(keyOf(orig.text));
        is(`${tag}: the agent's first answer is drawn`, true, !!row);
        if (!row) continue;
        await centre(row.k); await settled();
        row = await rowOf(keyOf(orig.text));
        if (phone) {
          await swipedRows();
          // Up and down is the chat's scroll, with a little sideways in it as a thumb has.
          const top0 = await browser.evaluate(() => document.querySelector('.chat').scrollTop);
          await drag(row.bx, row.by + 60, 7, -90);
          is(`${tag}: a drag up the chat over a message scrolls it, and starts no reply`, [0, null, true],
             [await swipedRows(), await strip(), (await browser.evaluate(() => document.querySelector('.chat').scrollTop)) !== top0]);
          await centre(row.k); await settled();
          row = await rowOf(keyOf(orig.text));
          // From the left edge: the system's back gesture, not ours.
          await drag(12, row.by, 110, 4);
          is(`${tag}: a swipe from the screen's left edge is left to the system`, [0, null], [await swipedRows(), await strip()]);
          // Part of the way, from where the message is now: read again with the chat at rest, just
          // before the finger comes down.
          await settled();
          row = await rowOf(keyOf(orig.text));
          await drag(row.bx, row.by, 34, 3, { hold: true, steps: 6 });
          await frames(2);
          const part = await cueOf(row.k);
          is(`${tag}: part of a swipe to the right: the message follows the finger and the arrow comes up behind it, not yet set`,
             { shown: true, armed: false, behind: true, level: true, moved: 34 }, { shown: part.shown, armed: part.armed, behind: part.behind, level: part.level, moved: part.moved });
          await shot(`${name}-1-swipe`);
          for (let i = 1; i <= 6; i++) { await touch('touchMove', row.bx + 34 + 60 * i / 6, row.by + 4); await sleep(16); }
          const far = await cueOf(row.k);
          is(`${tag}: ...past the mark the arrow is set, and the message drags no further than its stop`, [true, true], [far.armed, far.moved > 56 && far.moved <= 84]);
          await touch('touchEnd', 0, 0); await sleep(350);
          is(`${tag}: ...let go, the message is back in its place`, 0, (await cueOf(row.k)).moved);
          // A finger has just been on that message. No hover on a touch screen, so no Reply button
          // shows on any message: the swipe is the way in. Each button is still there, named, for
          // a screen reader.
          is(`${tag}: a touch screen has no hover, so with a finger just on a message no Reply button shows on any; each is still there for a screen reader`,
             { hover: 'none', pointer: 'coarse', seen: 0, named: true },
             await browser.evaluate(() => {
               const bs = [...document.querySelectorAll('.chat > .msg .reply-btn')];
               return { hover: matchMedia('(hover: none)').matches ? 'none' : 'hover', pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'not coarse',
                 seen: bs.filter(b => Number(getComputedStyle(b).opacity) > 0.1 && b.getBoundingClientRect().width > 2).length,
                 named: bs.length > 0 && bs.every(b => !!b.getAttribute('aria-label')) };
             }));
        } else {
          // The mouse over the answer: its button and no other.
          await browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(row.bx), y: Math.round(row.by) });
          await sleep(250);
          const own = await btnOf(row.k);
          const others = await browser.evaluate((k) => [...document.querySelectorAll('.chat > .msg .reply-btn')].filter(b => b.closest('.msg').dataset.k !== k && Number(getComputedStyle(b).opacity) > 0.1).length, row.k);
          is(`${tag}: the Reply button shows on the message under the mouse, named for whose message it is`,
             [true, L['chat.replyTo'].replace('{who}', chat.author), 0], [own?.shown, own?.name, others]);
          await shot(`${name}-2-hover`);
          // Focus and Enter, no mouse.
          await browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
          await browser.evaluate((k) => [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k).querySelector('.reply-btn').focus(), row.k);
          const focused = await btnOf(row.k);
          await browser.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
          await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
          await sleep(120);
          is(`${tag}: ...a keyboard reaches it, shown, and Enter starts the reply`, [true, quote], [focused?.shown, (await strip())?.quote]);
          await browser.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await sleep(120);
          is(`${tag}: ...and Esc lets it go, leaving the caret in the box`, [null, true],
             [await strip(), await browser.evaluate(() => document.activeElement === document.querySelector('.composer textarea'))]);
          await browser.evaluate((k) => [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k).querySelector('.reply-btn').click(), row.k);
          await sleep(120);
        }
        const s = await strip();
        is(`${tag}: the strip over the box: whose message, its start on one line, a named ✕, the box told and the caret in it`,
           { who: chat.author, quote, oneLine: true, x: L['chat.replyCancel'], described: true, focused: true }, s);
        await shot(`${name}-3-strip`);
        if (!phone) {
          // A sheet opened over a pending reply: its Esc closes the sheet, and the reply stays.
          await browser.evaluate(() => document.querySelector('.chat .msg .steps-link')?.click());
          const up = await until(() => !!document.querySelector('.modal'), 40);
          await browser.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await until(() => !document.querySelector('.modal'), 40);
          await sleep(150);
          is(`${tag}: Esc on a sheet opened over a reply closes the sheet and keeps the reply`, [true, false, quote],
             [up, await browser.evaluate(() => !!document.querySelector('.modal')), (await strip())?.quote]);
          await browser.evaluate(() => document.querySelector('.composer textarea').focus());
        }
        // Sent: the format, exactly.
        await type(TYPE[lang]);
        await send();
        const prompt = await sent();
        is(`${tag}: what is sent is the quote, in ${lang}, then the words`, byHand(lang, 'ai', quote, TYPE[lang]), prompt);
        is(`${tag}: ...and the strip is gone with it`, null, await strip());
        // The message as sent, with its card.
        await until((k) => [...document.querySelectorAll('.chat > .msg.me')].some(m => m.querySelector('.bubble .quote') && (m.querySelector('.bubble > p')?.textContent || '') === k), 60, TYPE[lang]);
        await browser.evaluate(() => { const b = document.querySelector('.chat'); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event('scroll')); });
        await sleep(400);
        const card = await browser.evaluate((t) => {
          const m = [...document.querySelectorAll('.chat > .msg.me')].reverse().find(m => (m.querySelector('.bubble > p')?.textContent || '') === t);
          const q = m && m.querySelector('.bubble .quote');
          return q ? { who: q.querySelector('.quote-who').textContent, quote: q.querySelector('.quote-text').textContent, button: q.tagName === 'BUTTON',
            above: q.getBoundingClientRect().bottom <= m.querySelector('.bubble > p').getBoundingClientRect().top + 1, words: m.querySelector('.bubble > p').textContent } : null;
        }, TYPE[lang]);
        is(`${tag}: the message as sent carries a card of what it answers, over its own words only`,
           { who: chat.author, quote, button: true, above: true, words: TYPE[lang] }, card);
        await shot(`${name}-4-sent`);
        const away = await rowOf(keyOf(orig.text));
        await browser.evaluate((t) => [...document.querySelectorAll('.chat > .msg.me')].reverse().find(m => (m.querySelector('.bubble > p')?.textContent || '') === t)?.querySelector('.quote')?.click(), TYPE[lang]);
        await sleep(500);
        const back = await rowOf(keyOf(orig.text));
        const lit = await browser.evaluate((k) => [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k).hasAttribute('data-lit'), row.k);
        is(`${tag}: ...and pressing it takes the chat to the original${away?.seen ? '' : ', off the screen until then,'} and lights it`, [true, true], [back?.seen, lit]);
        if (phone) {
          // A swipe that comes down on the chat while it still coasts from a flick, as a person
          // makes one right after scrolling. Chrome sends every event of that touch uncancelable.
          // The finger comes down the moment the flick is let go, on the middle of a message as it
          // will be by then: where it is at rest, less how far the coast has carried the chat when
          // a finger lands, which the browser reports on each try (about 58px, measured, so that is
          // the first guess). Short of the mark: it starts no reply.
          //
          // The flick's events say when they happened. Chrome reads a flick's speed from its events'
          // times, and an unstamped event's time is when it arrived: a runner that delivered the
          // lift 80ms late read as a finger held still and then let go, which flings nothing, and
          // every try then landed on a chat at rest (measured: [false,true] in all eight variants,
          // the macOS runner's answer, from that one delay). Stamped, the same delay still coasts.
          //
          // The row is about a touch that lands on a coast, so a try counts only if its touchstart
          // came uncancelable and on a message, and one that did not is tried again. If none does,
          // the machine could not make the coast, and that is said as n/a with what each touchstart
          // reported: a pass would claim a swipe that never happened, and a failure would blame the
          // chat for the browser. Which of the two a touchstart is, the browser decides, not the
          // chat, and the swipe on a chat at rest is proved by the rows above either way.
          const coast = `${tag}: a swipe that comes down while the chat still coasts from a flick starts all the same`;
          await browser.evaluate(() => { if (!window.__starts) { window.__starts = []; addEventListener('touchstart', (e) => window.__starts.push({ held: e.cancelable, on: !!e.target.closest?.('.msg[data-k]'), top: document.querySelector('.chat')?.scrollTop }), { capture: true, passive: true }); } });
          const tries = [];
          let started = false, shift = 58;
          for (let i = 0; i < 6 && !tries.some((t) => t && !t.held && t.on); i++) {
            await browser.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll')); });
            await settled();
            const at = await browser.evaluate((shift) => {
              const box = document.querySelector('.chat').getBoundingClientRect();
              const aims = [...document.querySelectorAll('.chat > .msg[data-k] .bubble')].map((b) => b.getBoundingClientRect())
                .map((r) => ({ x: r.left + Math.min(r.width / 2, 80), y: r.top + r.height / 2 - shift, h: r.height }))
                .filter((a) => a.y > box.top + 20 && a.y < box.bottom - 20).sort((a, b) => b.h - a.h);
              return { x: aims[0]?.x ?? box.left + box.width / 2, y: aims[0]?.y ?? box.top + box.height / 2, fx: box.left + box.width / 2, fy: box.bottom - 40 };
            }, shift);
            await swipedRows();
            const t0 = Date.now() / 1000;
            await touch('touchStart', at.fx, at.fy, t0);
            for (let j = 1; j <= 4; j++) { await touch('touchMove', at.fx, at.fy - 15 * j, t0 + 0.01 * j); await sleep(10); }
            await touch('touchEnd', 0, 0, t0 + 0.045);
            await touch('touchStart', at.x, at.y);
            for (let j = 1; j <= 5; j++) { await touch('touchMove', at.x + 8 * j, at.y + 1); await sleep(16); }
            const first = await browser.evaluate(() => window.__starts.at(-1) ?? null);
            started = (await swipedRows()) > 0;
            await touch('touchEnd', 0, 0); await settled();
            tries.push(first);
            if (first && Number.isFinite(first.top)) shift = first.top;
          }
          if (tries.some((t) => t && !t.held && t.on)) is(coast, true, started);
          else na(coast, `no try of ${tries.length} landed on a coast: touchstart came ${tries.map((t) => t ? `${t.held ? 'cancelable' : 'uncancelable'} on ${t.on ? 'a message' : 'the chat'}` : 'not at all').join(', ')}`);
        }
        if (!phone && lang === 'en') {
          // The owner's own reply, answered: it is quoted by its words, as "my message".
          const mine = await rowOf(keyOf(TYPE[lang]), true);
          await browser.evaluate((k) => [...document.querySelectorAll('.chat > .msg')].find(x => x.dataset.k === k)?.querySelector('.reply-btn')?.click(), mine?.k);
          await sleep(120);
          const s2 = await strip();
          is(`${tag}: the owner's own message can be answered, quoted by its words alone`, [L['sess.you'], TYPE[lang]], [s2?.who, s2?.quote]);
          await type(THANKS[lang]);
          await send();
          is(`${tag}: ...and goes as a reply to "my message"`, byHand(lang, 'me', TYPE[lang], THANKS[lang]), await sent());
          is(`${tag}: ...which reads back as one`, { who: 'me', quote: TYPE[lang], body: THANKS[lang] }, parseReply(await sent()));
        }
        } catch (e) { is(`${tag}: the chat's steps ran to the end`, 'ran', String(e?.message || e).split('\n')[0]); }
      }
    }
  }
  is('the page broke no content-security rule', [], [...csp, ...(browser.cspViolations ? browser.cspViolations() : [])]);
} finally {
  try { await browser.close(); } catch {}
  srv.close();
}
process.stdout.write(rows.join('\n') + '\n');
// Explicitly: a keep-alive socket of the served dir holds node open after everything is done.
process.exit(0);
