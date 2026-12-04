// test/helpers/chat-send.mjs — a message is in the chat the moment it is sent. Run from
// phone-check.mjs: in its main run, and alone with `--chat-only`.
//
// Reported from the phone and the desk alike: "there are no animations when we send a message (this
// should be optimistic too, not wait on the chatbox)". A send waited for the server before the box
// cleared and before anything showed, so a slow link read as a button that did nothing; the chat
// had no sign of an agent at work; the box sat high in its bar with a strip of nothing under it;
// and a picture in the box was its file name and size.
//
// The fixture backend answers a send after `gf.fixture.delay` ms, so "before the answer" is a
// window this file holds open on purpose (2 s), not a race it hopes to win. Watched going red
// against staging's committed build (web/phone.js and phone.css of the release before this): every
// row below but the order of a queue, which the old client also kept, once the server answered.
import { sleep } from '../../lib/browser.mjs';

export async function chatSend({ b, is }) {
  const until = async (fn, a, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await b.evaluate(fn, a).catch(() => null); if (v) return v; await sleep(40); }
    return null;
  };
  const open = async (session) => {
    await b.evaluate((s) => { location.hash = `#/p/acme-api/s/${s}`; }, session);
    await until((s) => location.hash.endsWith('/' + s) && !!document.querySelector('.composer textarea') && !!document.querySelector('.chat > .thinking'), session);
    await sleep(500);
  };
  const type = async (text) => {
    await b.evaluate(() => document.querySelector('.composer textarea')?.focus());
    await b.call('Input.insertText', { text });
    await sleep(60);
  };
  const send = () => b.evaluate(() => document.querySelector('.composer button[type=submit]')?.click());
  const mine = (text) => b.evaluate((t) => [...document.querySelectorAll('.chat .msg.me')].filter(m => m.querySelector('.bubble')?.textContent.trim() === t).length, text);
  const fixture = (k, v) => b.evaluate(([k, v]) => { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); }, [k, v]);
  await b.viewport(390, 844);

  // ── a slow server: the bubble is there first, and there is one when it answers ─────────────
  await fixture('gf.fixture.delay', '2000');
  await open('docs-pass');
  const ONE = 'optimistic: in the chat before the server answers';
  await type(ONE);
  const t0 = Date.now();
  await send();
  // Waited for, not read once, and only for 800 ms of the server's 2000: a slow machine still
  // has to draw it well before the answer, and a bubble the answer drew would come too late.
  const seen = await until((t) => [...document.querySelectorAll('.chat .msg.me')].filter(m => m.querySelector('.bubble')?.textContent.trim() === t).length, ONE, 800);
  const at = Date.now() - t0;
  is('a sent message is in the chat at once, before a slow server has answered', 1, seen || 'bubble not found');
  is('...marked as on its way', true, await b.evaluate((t) => [...document.querySelectorAll('.chat .msg.me.sending')].some(m => m.textContent.includes(t)), ONE));
  is('...and the box is empty already', '', await b.evaluate(() => document.querySelector('.composer textarea')?.value ?? 'no box'));
  is('...with that much time left before the answer', true, at < 1500 || `${at} ms`);
  // The element the server's copy lands in: the same node, marked here, or it was redrawn.
  await b.evaluate((t) => { const m = [...document.querySelectorAll('.chat .msg.me')].find(m => m.textContent.includes(t)); if (m) m.__probe = 1; }, ONE);
  // The agent at work, in a slot that was there before it and keeps its height.
  is('the agent at work is the chat\'s last row, its ship under way', true,
     !!(await until(() => { const l = document.querySelector('.chat')?.lastElementChild; return l?.matches('.thinking.on') && !!l.querySelector('.fship'); })));
  await until(() => !document.querySelector('.chat .msg.me.sending'), null, 6000);
  await sleep(1500);
  is('once the server answers, the message is in the chat exactly once', 1, await mine(ONE));
  is('...in the same element, not a new one drawn over it', true,
     await b.evaluate((t) => [...document.querySelectorAll('.chat .msg.me')].some(m => m.textContent.includes(t) && m.__probe === 1), ONE));
  is('...and no longer marked as on its way', 0, await b.evaluate(() => document.querySelectorAll('.chat .msg.me.sending, .chat .msg.me.failed').length));
  const slot = await b.evaluate(() => { const l = document.querySelector('.chat > .thinking'); return l ? Math.round(l.getBoundingClientRect().height) : -1; });
  await b.evaluate(() => { location.hash = '#/p/acme-api/s/types'; });
  await until(() => location.hash.endsWith('/types') && !!document.querySelector('.chat > .thinking:not(.on)'));
  is('...and the slot holds the same height with no ship in it', slot,
     await b.evaluate(() => Math.round(document.querySelector('.chat > .thinking:not(.on)')?.getBoundingClientRect().height ?? -2)));

  // ── refused: the message stays, said not sent, and one tap sends it again ─────────────────
  await fixture('gf.fixture.delay', '300');
  await fixture('gf.fixture.shipped', 'types');
  await open('types');
  const TWO = 'refused the first time: the words are kept';
  await type(TWO);
  await send();
  is('a refused send stays in the chat', true, !!(await until((t) => [...document.querySelectorAll('.chat .msg.me.failed')].some(m => m.textContent.includes(t)), TWO)));
  is('...says it was not sent', true, await b.evaluate(() => /Not sent/.test(document.querySelector('.chat .msg.me.failed .who')?.textContent || '')));
  is('...with its words intact', 1, await mine(TWO));
  await fixture('gf.fixture.shipped', null);
  await b.evaluate(() => document.querySelector('.chat .msg.me.failed .retry')?.click());
  await until(() => !document.querySelector('.chat .msg.me.failed, .chat .msg.me.sending'), null, 6000);
  await sleep(1200);
  is('...and Retry sends it: once, and no longer failed', '1 0', `${await mine(TWO)} ${await b.evaluate(() => document.querySelectorAll('.chat .msg.me.failed').length)}`);

  // ── two sent while a turn runs: in the order they were sent, once each ───────────────────
  await open('list-pages');
  const A = 'queued first', B = 'queued second';
  await type(A); await send(); await sleep(80);
  await type(B); await send(); await sleep(80);
  const order = () => b.evaluate(([a, c]) => [...document.querySelectorAll('.chat .msg.me .bubble')].map(x => x.textContent.trim()).filter(t => t === a || t === c).join(' > '), [A, B]);
  is('two sent mid-turn are both in the chat at once, in order', `${A} > ${B}`, await order());
  await until(() => !document.querySelector('.chat .msg.me.sending'), null, 6000);
  await sleep(1200);
  is('...and in the same order once queued, once each', `${A} > ${B}`, await order());
  await fixture('gf.fixture.delay', null);

  // ── reduced motion: the same end state, no movement ───────────────────────────────────────
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open('docs-pass');
  await type('sent with motion reduced'); await send(); await sleep(60);
  is('under reduced motion a sent message goes in without moving', 'none',
     await b.evaluate(() => { const m = [...document.querySelectorAll('.chat .msg.me')].pop(); return m ? getComputedStyle(m).animationName : 'bubble not found'; }));
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await type('sent with motion'); await send(); await sleep(60);
  is('...and rises from the box where motion is welcome', 'msg-in',
     await b.evaluate(() => { const m = [...document.querySelectorAll('.chat .msg.me')].pop(); return m ? getComputedStyle(m).animationName : 'bubble not found'; }));
  await b.call('Emulation.setEmulatedMedia', { features: [] });

  // ── the box in its bar: as much room under it as over it, and the inset once ──────────────
  const gaps = () => b.evaluate(() => {
    const c = document.querySelector('.composer'), r = document.querySelector('.composer-row');
    if (!c || !r) return 'no composer';
    const C = c.getBoundingClientRect(), R = r.getBoundingClientRect(), top = parseFloat(getComputedStyle(c).borderTopWidth) || 0;
    return { over: Math.round(R.top - C.top - top), under: Math.round(C.bottom - R.bottom) };
  });
  for (const [label, w, h, mobile] of [['1440', 1440, 900, false], ['393', 393, 852, true]]) {
    await b.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await open('types');
    const g = await gaps();
    is(`${label} the box sits in the middle of its bar`, true, (g.under === g.over) || JSON.stringify(g));
  }
  const inset = await b.call('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } }).then(() => true, () => false);
  if (inset) {
    await sleep(300);
    const g = await gaps();
    is('393 with a home indicator, the room under the box is the inset, once', 34, g.under);
    await b.call('Emulation.setSafeAreaInsetsOverride', { insets: {} }).catch(() => {});
  }
  await b.call('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await b.viewport(390, 844);

  // ── a picture in the box is its picture, a file its name ─────────────────────────────────
  await open('types');
  await b.evaluate(() => new Promise((done) => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'); x.fillStyle = '#5fd7d7'; x.fillRect(0, 0, 64, 64);
    c.toBlob((blob) => {
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'WhatsApp Image 2026-01-01 at 09.00.00.png', { type: 'image/png' }));
      dt.items.add(new File(['a,b\n1,2\n'], 'report.csv', { type: 'text/csv' }));
      document.querySelector('form.composer').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      done(true);
    }, 'image/png');
  }));
  await until(() => document.querySelectorAll('form.composer .att').length === 2);
  await sleep(300);
  const chips = await b.evaluate(() => [...document.querySelectorAll('form.composer .att')].map(a => {
    // what a reader SEES: the screen reader's line is clipped away (.sr), the rest is on the tile
    const seen = [...a.querySelectorAll('*')].filter(n => n.children.length === 0 && n.textContent.trim() && !n.closest('.sr'))
      .filter(n => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; }).map(n => n.textContent.trim());
    return { img: !!a.querySelector('img'), seen: seen.join(' '), name: a.querySelector('.att-name')?.textContent.trim() || '' };
  }));
  const pic = chips.find(c => c.img), file = chips.find(c => !c.img);
  // ...save its number, which is the [Image N] it stands for in the words (web/ui/marks.js): the
  // first picture is 1. A name or a size beside it would still be a failure.
  is('a picture in the box is its thumbnail, with no name and no size, only its number', '1', pic ? pic.seen : 'no picture chip');
  is('...and a file that is not a picture keeps its name', 'report.csv', file ? file.name : 'no file chip');
  await b.evaluate(() => [...document.querySelectorAll('form.composer .att-x')].forEach(x => x.click()));
}
