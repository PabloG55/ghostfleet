// test/helpers/chat-attach.mjs — pictures in a message, the keyboard put away, the viewer, the
// one-row session header and Settings at a desk. Run from phone-check.mjs: in its main run, and
// alone with `--attach-only`.
//
// Reported from the installed iPhone app: after picking a photo the caret jumped to the top of
// the words; the keyboard could not be put away; a picture could not be looked at; the header was
// two cramped lines; and the pictures reached the session as a list of paths after the words,
// so "this one" had nothing to point at.
//
// The upload is the fixture backend's stand-in (api.js, gf.fixture.attach): a path that names
// nothing, in order. What was delivered is read back from the fixture's record of each call.
import { sleep } from '../../lib/browser.mjs';
import { press } from './press.mjs';

const DIR = '/home/you/.claude/fleet/attach/demo';

export async function chatAttach({ b, is }) {
  const until = async (fn, a, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await b.evaluate(fn, a).catch(() => null); if (v) return v; await sleep(40); }
    return null;
  };
  const open = async (session) => {
    await b.evaluate((s) => { location.hash = `#/p/acme-api/s/${s}`; }, session);
    await until((s) => location.hash.endsWith('/' + s) && !!document.querySelector('.composer textarea') && !!document.querySelector('.chat .msg') && !document.querySelector('.sess-head .sk-ghost'), session);
    await sleep(600);
  };
  const box = () => b.evaluate(() => { const t = document.querySelector('.composer textarea');
    return { value: t.value, at: t.selectionStart, focused: document.activeElement === t }; });
  const setBox = async (text, at = text.length, focus = true) => {
    await b.evaluate(() => { const t = document.querySelector('.composer textarea'); t.focus(); t.select(); });
    await b.call('Input.insertText', { text: text || ' ' });
    await b.evaluate(([text, at, focus]) => { const t = document.querySelector('.composer textarea');
      if (!text) { t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); }
      t.setSelectionRange(at, at); if (!focus) t.blur(); }, [text, at, focus]);
    await sleep(80);
  };
  // The picker as a phone runs it: the attach button is pressed, the box loses the focus and comes
  // back with its caret at the start, and the files arrive on the hidden input.
  const pick = async (names) => {
    await b.evaluate(() => document.querySelector('.attach-btn').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await b.evaluate((names) => new Promise((done) => {
      const t = document.querySelector('.composer textarea'); t.blur(); t.setSelectionRange(0, 0);
      const c = document.createElement('canvas'); c.width = 600; c.height = 400;
      const x = c.getContext('2d'); x.fillStyle = '#1f6f78'; x.fillRect(0, 0, 600, 400); x.fillStyle = '#ffd75f'; x.fillRect(150, 100, 300, 200);
      c.toBlob((blob) => {
        const dt = new DataTransfer();
        for (const n of names) dt.items.add(n.endsWith('.png') ? new File([blob], n, { type: 'image/png' }) : new File(['a,b\n'], n, { type: 'text/csv' }));
        const i = document.querySelector('.composer input[type=file]');
        i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); done(true);
      }, 'image/png');
    }), names);
    await until(() => !document.querySelector('.composer .att-up'));
    await sleep(150);
  };
  const clear = async () => {
    await b.evaluate(() => [...document.querySelectorAll('.composer .att-x')].forEach(x => x.click()));
    await sleep(100);
    await setBox('', 0, false);
  };
  // What the last send delivered, with the stand-in's running number made relative.
  const sent = async () => {
    await sleep(500);
    const p = await b.evaluate(async () => (await (await import('./api.js')).getAudit()).rows.filter(r => r.verb === 'fleet_send').map(r => r.args.prompt).at(-1) ?? null);
    if (p == null) return 'nothing sent';
    const nums = [...p.matchAll(/\/(\d+)\.(?:png|jpg|txt)/g)].map(m => Number(m[1]));
    const low = Math.min(...nums);
    return p.replaceAll(DIR, 'DIR').replace(/DIR\/(\d+)\./g, (_, n) => `DIR/${n - low + 1}.`);
  };
  const send = () => b.evaluate(() => document.querySelector('.composer button[type=submit]').click());

  await b.viewport(390, 844);
  await b.evaluate((d) => { localStorage.setItem('gf.fixture.attach', d); localStorage.removeItem('gf.fixture.delay'); localStorage.removeItem('gf.fixture.shipped'); localStorage.removeItem('gfw.drafts'); }, DIR);
  await open('docs-pass');

  // ── 1. attaching keeps your place ─────────────────────────────────────────────────────────
  await setBox('look at here please', 8);
  await pick(['one.png']);
  let s = await box();
  is('attaching puts a numbered marker where the caret was', 'look at [Image 1] here please', s.value);
  is('...with the caret just after it, not at the top', 'look at [Image 1] '.length, s.at);
  is('...and the box still focused', true, s.focused);
  is('...its thumbnail numbered to match', '1', await b.evaluate(() => document.querySelector('.composer .att .att-n')?.textContent || 'no number'));
  await clear();
  await setBox('not focused', 0, false);
  await pick(['one.png']);
  is('a box that was not focused is not focused by an attach', false, (await box()).focused);
  await clear();

  // The reader, up the conversation, stays on the same line. A short screen, so there is an up.
  await b.viewport(390, 520);
  await sleep(300);
  await b.evaluate(() => { const c = document.querySelector('.chat'); c.scrollTop = Math.round((c.scrollHeight - c.clientHeight) / 2); });
  await sleep(300);
  const place = () => b.evaluate(() => { const c = document.querySelector('.chat'); return Math.round(c.scrollTop); });
  const was = await place();
  await setBox('hold still', 4);
  await pick(['one.png', 'two.png']);
  await sleep(300);
  is('there is conversation to be up in', true, was > 0 ? true : await b.evaluate(() => { const c = document.querySelector('.chat'); return `${c.scrollHeight} in ${c.clientHeight}`; }));
  is('an attach leaves the message list where the reader had it', was, await place());
  await clear();
  await b.viewport(390, 844);

  // ── 2. a tap on the conversation puts the keyboard away ───────────────────────────────────
  const focused = () => b.evaluate(() => document.activeElement === document.querySelector('.composer textarea'));
  const focus = () => b.evaluate(() => document.querySelector('.composer textarea').focus());
  const tap = (sel) => b.evaluate((q) => { const n = document.querySelector(q); n?.click(); return !!n; }, sel);
  await focus();
  is('a tap on a message blurs the box', 'true false', `${await tap('.chat .msg .bubble')} ${await focused()}`);
  await focus();
  await tap('.chat');
  is('...and a tap on the list between messages too', false, await focused());
  await focus();
  is('a tap on a control in the conversation does not', 'true true', `${await tap('.chat .msg .read-btn:not(.hold)')} ${await focused()}`);
  await tap('.chat .msg .read-btn.on');
  await focus();
  await b.evaluate(() => { const p = document.querySelector('.chat .msg .bubble'); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await tap('.chat .msg .bubble');
  is('...nor one that has words selected', true, await focused());
  await b.evaluate(() => getSelection().removeAllRanges());

  // ── 3. a picture, full screen over the chat ───────────────────────────────────────────────
  await setBox('see', 3);
  await pick(['one.png']);
  const under = () => b.evaluate(() => ['.sess-head', '.tabs', '.chat', '.composer', '.composer textarea', '.composer .att'].map(q => {
    const r = document.querySelector(q)?.getBoundingClientRect(); return r ? `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}` : q + ' missing'; }).join(' '));
  const before = await under();
  const view = async () => { await tap('.composer .att-view'); return !!(await until(() => { const i = document.querySelector('.viewer img'); return !!i && i.complete && i.naturalWidth > 0; }, null, 2000)); };
  const first = await view();
  is('a tap on the thumbnail opens the picture', true, first);
  const fit = await b.evaluate(() => { const v = document.querySelector('.viewer')?.getBoundingClientRect(), i = document.querySelector('.viewer img')?.getBoundingClientRect();
    return !v || !i ? 'no viewer' : `${Math.round(v.width)}x${Math.round(v.height)} ${i.width <= v.width + 0.5 && i.height <= v.height + 0.5}`; });
  is('...over the whole screen, the picture fit inside it', '390x844 true', fit);
  is('...with nothing under it moved', `true ${before}`, `${first} ${await under()}`);
  await tap('.viewer-x');
  is('...closed by its X', 'true true', `${first} ${!!(await until(() => !document.querySelector('.viewer'), null, 1000))}`);
  is('...and nothing moved by closing it', `true ${before}`, `${first} ${await under()}`);
  const forEsc = await view();
  await sleep(200);                        // the viewer's listeners are in after a paint
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
  is('Esc closes it', 'true false', `${forEsc} ${await b.evaluate(() => !!document.querySelector('.viewer'))}`);
  const touch = (type, pts) => b.call('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const drag = async (from, to) => {
    await touch('touchStart', from);
    for (let i = 1; i <= 6; i++) await touch('touchMove', from.map(([x, y], n) => [x + (to[n][0] - x) * i / 6, y + (to[n][1] - y) * i / 6]));
    await touch('touchEnd', []);
    await sleep(200);
  };
  const open_ = () => b.evaluate(() => !!document.querySelector('.viewer'));
  const zoom = () => b.evaluate(() => { const i = document.querySelector('.viewer img'); return i ? Math.round(i.getBoundingClientRect().width / i.offsetWidth * 10) / 10 : 0; });
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const forSwipe = await view();
  await drag([[195, 400]], [[195, 640]]);
  is('a swipe down closes it', 'true false', `${forSwipe} ${await open_()}`);
  await view();
  await sleep(200);
  await drag([[160, 422], [230, 422]], [[90, 422], [300, 422]]);
  is('two fingers spread zoom it', true, (await zoom()) > 1.5 ? true : `${await zoom()}x`);
  await tap('.viewer-x');
  await sleep(150);
  const forDark = await view();
  await sleep(200);
  const dbl = async () => { for (let i = 0; i < 2; i++) { await touch('touchStart', [[195, 422]]); await touch('touchEnd', []); await sleep(60); } await sleep(150); };
  await dbl();
  is('a double tap zooms it', 2.5, await zoom());
  await sleep(350);
  await dbl();
  is('...and another puts it back', 1, await zoom());
  await sleep(350);
  await touch('touchStart', [[195, 60]]); await touch('touchEnd', []);
  await sleep(300);
  is('a tap on the dark around it closes it', 'true false', `${forDark} ${await open_()}`);
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await clear();

  // ── 5. each file goes where it was attached ───────────────────────────────────────────────
  await setBox('compare and tell me', 'compare'.length);
  await pick(['one.png']);
  await b.evaluate(() => { const t = document.querySelector('.composer textarea'); t.focus(); const at = t.value.indexOf('and') + 3; t.setSelectionRange(at, at); });
  await pick(['two.png']);
  is('two attaches are two markers, each at its spot', 'compare [Image 1] and [Image 2] tell me', (await box()).value);
  await send();
  is('the session gets each path where its marker stood, in order', 'compare [Image 1: DIR/1.png] and [Image 2: DIR/2.png] tell me', await sent());
  const bubble = await b.evaluate(() => [...document.querySelectorAll('.chat .msg.me .bubble')].at(-1)?.querySelector('p')?.textContent);
  is('the sent bubble shows the markers and no path', 'compare [Image 1] and [Image 2] tell me', bubble);
  is('...with its numbered pictures under the words', '1,2', await b.evaluate(() => [...[...document.querySelectorAll('.chat .msg.me .bubble')].at(-1).querySelectorAll('.msg-img .att-n')].map(x => x.textContent).join(',')));
  await b.evaluate(() => [...document.querySelectorAll('.chat .msg-img')].at(-1)?.click());
  is('a tap on a picture in a message opens it', true, !!(await until(() => !!document.querySelector('.viewer img'), null, 1000)));
  await tap('.viewer-x');
  await sleep(1500);

  await setBox('first', 5);
  await pick(['one.png', 'two.png']);
  await tap('.composer .att-x');
  await sleep(150);
  is('removing a thumbnail removes its marker', 'first [Image 2] ', (await box()).value);
  await send();
  is('...and only the other file is sent', 'first [Image 2: DIR/1.png]', await sent());

  await setBox('words', 5);
  await pick(['one.png']);
  await setBox('I deleted the marker', 20);
  await send();
  is('a picture whose marker was deleted is still sent, at the end', 'I deleted the marker [Image 1: DIR/1.png]', await sent());

  await setBox('', 0);
  await pick(['one.png', 'two.png']);
  await send();
  is('only pictures: they go in the order added', '[Image 1: DIR/1.png] [Image 2: DIR/2.png]', await sent());

  await setBox('data', 4);
  await pick(['report.csv']);
  is('a file that is not a picture is marked as a file', 'data [File 1] ', (await box()).value);
  await send();
  is('...and goes in its place too', 'data [File 1: DIR/1.txt]', await sent());
  await sleep(300);

  // ── 4. the header is one row ──────────────────────────────────────────────────────────────
  // ONE ROW, AT EVERY WIDTH, in the owner's words: "the back arrow, the boat icon, the name, ready
  // and the … dots should be in one row". api-fix is working, so Interrupt and Pause are on that
  // row too, which is the least room the name ever has; 320 is the narrowest phone.
  const ROW = () => {
    const head = document.querySelector('.main .sess-head');
    const acts = [...head.querySelectorAll('.sess-acts .btn')].filter(e => !e.closest('.sk') && e.getClientRects().length);
    const q = ['back', 'ship', 'name', 'state', ...acts.map(e => e.getAttribute('aria-label') || e.textContent.trim()), 'More'];
    const parts = [head.querySelector('.back-link'), head.querySelector('.fship'), head.querySelector('h1'), head.querySelector('.sess-meta .pill'), ...acts, head.querySelector('.more-btn')];
    if (parts.some(p => !p || !p.getClientRects().length)) return 'a part is missing: ' + q.filter((x, i) => !parts[i] || !parts[i].getClientRects().length).join(', ');
    const R = parts.map(p => p.getBoundingClientRect()), mids = R.map(r => r.top + r.height / 2), H = head.getBoundingClientRect();
    const pill = head.querySelector('.sess-meta .pill'), h1 = head.querySelector('h1');
    return { spread: Math.max(...mids) - Math.min(...mids) <= 4 ? 'one row' : q.map((x, i) => `${x} ${Math.round(mids[i])}`).join(', '),
             order: R.every((r, i) => !i || r.left >= R[i - 1].right - 1), controls: q.length - 5,
             whole: pill.scrollWidth <= pill.clientWidth + 1, cut: h1.scrollWidth > h1.clientWidth,
             h: Math.round(H.height), branch: head.querySelectorAll('.branch').length, pr: head.querySelectorAll('.tag.pr').length };
  };
  for (const [w, h] of [[320, 700], [390, 844], [1440, 900]]) {
    await b.viewport(w, h);
    await open('api-fix');
    const row = await b.evaluate(ROW);
    is(`${w}: back, ship, name, state, Interrupt, Pause and More share one row`, 'one row', row.spread ?? row);
    is(`${w}: ...in that order, none over another`, true, row.order);
    is(`${w}: ...with both controls shown`, 2, row.controls);
    is(`${w}: ...the state whole`, true, row.whole);
    is(`${w}: ...in a header one row tall`, true, row.h <= 60 ? true : row.h);
    is(`${w}: ...with no branch and no PR in it`, '0 0', `${row.branch} ${row.pr}`);
    await tap('.main .sess-head .more-btn');
    const menu = await until(() => { const m = document.querySelector('.main .sess-head .menu-info .branch'); return m && m.getClientRects().length ? m.textContent.trim() : null; }, null, 1500);
    is(`${w}: the branch is at the top of More`, true, !!menu);
    await tap('.main .sess-head .more-btn');
    // The name's text is lengthened in place: this asks what the bar does with a long name, which
    // is the CSS's answer whatever the name is. (The stills use a session that really has one.)
    const long = await b.evaluate(() => {
      const h = document.querySelector('.main .sess-head h1'), p = document.querySelector('.main .sess-head .sess-meta .pill'), m = document.querySelector('.main .sess-head .more-btn');
      window.__name = h.textContent; h.textContent = 'a-very-long-session-name-'.repeat(8);
      const r = { cut: h.scrollWidth > h.clientWidth && h.getBoundingClientRect().height <= 24,
                  pill: p.getBoundingClientRect().height <= 28 && p.scrollWidth <= p.clientWidth + 1 && p.getBoundingClientRect().right <= m.getBoundingClientRect().left,
                  more: m.getBoundingClientRect().right <= innerWidth };
      return { said: `${r.cut} ${r.pill} ${r.more}` };
    });
    long.again = await b.evaluate(ROW);
    await b.evaluate(() => { document.querySelector('.main .sess-head h1').textContent = window.__name; });
    is(`${w}: a long name ends in an ellipsis, the state whole and More on screen`, 'true true true', long.said);
    is(`${w}: ...still one row`, 'one row', long.again.spread ?? long.again);
    is(`${w}: ...the bar the height it was`, row.h, long.again.h);
  }

  // ── 7. a tap while something moves acts at once ───────────────────────────────────────────
  // A closing dialog and a change of screen are drawn as a view transition, and while one runs a
  // captured element takes no tap: with the root captured, Chrome sent every press made during the
  // motion to <html>, so a tap right after closing a picture, or on a chat that was settling in,
  // did nothing at all. Animations run at a tenth of their speed here so that each press is sure to
  // land while the motion runs; each is a real press at the place on screen, hit-tested as a
  // finger's is (element.click() is not), and records what it hit and which motion was running.
  const pressAt = async (sel, text, finger) => {
    const p = await b.evaluate(([q, text]) => {
      const n = [...document.querySelectorAll(q)].find(x => !text || x.textContent.includes(text));
      if (!n) return null; const r = n.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + Math.min(r.height / 2, 20))];
    }, [sel, text]);
    if (!p) return false;
    if (finger) { await touch('touchStart', [p]); await touch('touchEnd', []); }
    else for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 });
    return true;
  };
  const moving = (kind) => until((kind) => document.documentElement.dataset.vt === kind && !('vtOld' in document.documentElement.dataset)
    && document.getAnimations().some(a => String(a.effect?.pseudoElement || '').startsWith('::view-transition')), kind, 3000);
  const pressed = () => b.evaluate(() => (window.__press || []).at(-1) || 'nothing');
  await b.evaluate(() => { window.__press = []; addEventListener('pointerdown', (e) => {
    const n = e.target, what = n.closest('textarea') ? 'textarea' : n.closest('.panel') ? 'panel' : n.tagName.toLowerCase();
    window.__pressed = { n, x: e.clientX, y: e.clientY };
    window.__press.push(`${what} during ${document.documentElement.dataset.vt || 'nothing'}`); }, true); });
  // what that press hit, against what is at the same place once nothing moves
  const sameAsStill = async () => { await until(() => !document.documentElement.dataset.vt, null, 6000);
    return b.evaluate(() => { const p = window.__pressed; const at = p && document.elementFromPoint(p.x, p.y); return !!at && at === p.n ? 'what is there' : `${p?.n?.tagName} not ${at?.tagName}.${at?.className}`; }); };
  const still = () => until(() => !document.documentElement.dataset.vt, null, 6000);
  const slow = async (on) => { if (on) await still(); await b.call('Animation.setPlaybackRate', { playbackRate: on ? 0.1 : 1 }); };
  await b.call('Animation.enable');
  // MOTION IS ASKED FOR HERE, NEVER INHERITED: these rows are about presses made while something
  // moves, and a reader who asked for less motion gets none, so there is nothing to press during.
  // A macOS runner's Chrome reports reduced motion, and all three rows read "during nothing" there
  // (Chrome with --force-prefers-reduced-motion reproduces it). Put back as the machine has it after.
  await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  // (docs-pass: no question waits on its pane, so no sheet the press would close lies over it)
  await b.viewport(390, 844);
  await open('docs-pass');
  await setBox('', 0, false);
  await pick(['one.png']);
  const shown = await view();
  await slow(true);
  await pressAt('.viewer-x', '', true);
  const going = await moving('close') && !(await b.evaluate(() => !!document.querySelector('.viewer:not([data-leaving])')));
  await pressAt('.main .sess-head h1', '', true);
  const closing = await pressed();
  is('a tap made while the picture is still going reaches what is under it', 'true true what is there, during close', `${shown} ${!!going} ${await sameAsStill()}, ${closing.replace(/^.* during /, 'during ')}`);
  await slow(false);
  await slow(true);
  await b.evaluate(() => { location.hash = '#/settings'; });
  // pressed once the screen coming in is far enough in for a finger to reach it, and still moving
  const pushing = await moving('push') && await until(() => { const r = document.querySelector('.main .panel')?.getBoundingClientRect();
    return !!r && r.left + r.width / 2 < innerWidth - 20 && r.left > 1; }, null, 2000);
  await pressAt('.main .panel', '', true);
  is('a tap on a phone screen still sliding in reaches it', 'true panel during push', `${!!pushing} ${await pressed()}`);
  await slow(false);
  await b.viewport(1440, 900);
  await open('api-fix');
  await clear();
  await slow(true);
  await pressAt('.split-list article.card', 'docs-pass', false);
  const switching = await moving('sess') && await until(() => location.hash.endsWith('/docs-pass') && !!document.querySelector('.split > .session .composer textarea'), null, 2000);
  await pressAt('.split > .session .composer textarea', '', false);
  is('a click on a desk chat still settling in reaches it', 'true textarea during sess', `${!!switching} ${await pressed()}`);
  await slow(false);
  await still();
  await b.call('Emulation.setEmulatedMedia', { features: [] });

  // ── 8. Settings at a desk is a composed page ────────────────────────────────────────────────
  // It was a 760 px column against the sidebar with the rest of a 1920 px screen empty. A page,
  // not a dialog (views.jsx Settings says why): centred in the main area, with an index of its
  // sections beside them from 1200 px. A phone's page is the column it was.
  const settings = () => b.evaluate(() => {
    const main = document.querySelector('.main'), page = main?.querySelector(':scope > .page, .page');
    if (!page || !page.querySelector('.panel')) return null;
    const m = main.getBoundingClientRect(), cs = getComputedStyle(main), r = page.getBoundingClientRect(), ps = getComputedStyle(page);
    const inner = { left: m.left + parseFloat(cs.paddingLeft), right: m.left + main.clientWidth - parseFloat(cs.paddingRight) };
    const own = page.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight);
    const index = [...page.querySelectorAll('.settings-index button')].filter(x => x.getClientRects().length);
    const first = page.querySelector('.panel').getBoundingClientRect();
    return { off: Math.round((r.left + r.right) / 2 - (inner.left + inner.right) / 2), width: Math.round(r.width),
             left: Math.round(r.left - inner.left), index: index.map(x => x.textContent.trim()),
             beside: index.length ? index[0].getBoundingClientRect().right < first.left : false, panel: Math.round(first.width), room: Math.round(own) };
  });
  // THE INDEX ON A PAGE SHORTER THAN IT. At a desk five of the eight sections cannot be brought
  // to the top, so a tap on one ends at the page's foot, where "the end marks the last section"
  // said About to a tap on Notifications. And Connected apps grows by a sixth of the page when its
  // read lands, which on a slow runner was while the page was still moving: a tap on About stopped
  // at the old foot with Connected apps marked (seen on CI). Its read is held here from before the
  // tap until the page has moved, so every run gets the order the slow one got, and not by luck;
  // under reduced motion the scroll is a jump, and the read then lands just after it.
  const held = []; let hold = false;
  const off = b.onEvent((m, p) => { if (m !== 'Fetch.requestPaused') return;
    if (hold) held.push(p.requestId); else b.call('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}); });
  const letGo = () => { hold = false; for (const id of held.splice(0)) b.call('Fetch.continueRequest', { requestId: id }).catch(() => {}); };
  await b.call('Network.enable');
  await b.call('Network.setBypassServiceWorker', { bypass: true });
  await b.call('Fetch.enable', { patterns: [{ urlPattern: '*connect-apps.json*' }] });
  // what is marked, against what the page shows: the section at the top, whether it is at its end,
  // and which sections' headings are on screen
  const index = () => b.evaluate(() => {
    const m = document.querySelector('.main'), mr = m.getBoundingClientRect(), name = (p) => (p.querySelector('h2')?.textContent || '').trim();
    const ps = [...document.querySelectorAll('.page.settings section.panel')];
    const seen = ps.filter(p => { const r = p.getBoundingClientRect(); return r.top >= mr.top - 1 && r.top < mr.bottom - 40; }).map(name);
    return { on: document.querySelector('.settings-index button.on')?.textContent.trim() || '', top: name(ps.filter(p => p.getBoundingClientRect().top <= mr.top + 80).pop() || ps[0]),
      end: m.scrollTop >= m.scrollHeight - m.clientHeight - 2, seen, at: Math.round(m.scrollTop), h: `${m.scrollHeight}/${m.clientHeight}` };
  });
  // the page has stopped: the same place twice, a quarter of a second apart
  const settled = async () => { let was = -1;
    for (let i = 0; i < 40; i++) { const at = await b.evaluate(() => document.querySelector('.main').scrollTop); if (at === was) return; was = at; await sleep(250); } };
  const wheel = async (dy) => { const [x, y] = await b.evaluate(() => { const r = document.querySelector('.page.settings section.panel').getBoundingClientRect(), m = document.querySelector('.main').getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(m.top + m.height / 2)]; });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }); };
  // SETTINGS_LATE_FRAME=<ms>: Settings is drawn and its first frame held back that long, as on a
  // runner slow to draw it. A press that does not wait for its target makes no click there.
  for (const [w, h] of [[1440, 900], [1920, 1000]]) {
    await b.viewport(w, h);
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/api-fix'; });
    await until(() => !document.querySelector('.page.settings'), null, 4000);
    // A FIRST VISIT, which is the one that grows: what Settings read is kept while the app is open and shown at once on
    // the way back, so only a fresh load of the app has nothing to show in Connected apps' place.
    await b.evaluate(() => { window.__before = 1; location.reload(); });
    // In demo data a fresh load stands at the lock again, and is let in as the run was at its start.
    await until(() => { if (window.__before) return false;
      [...document.querySelectorAll('.auth-card button')].find(x => /continue without|continuar sin/i.test(x.textContent))?.click();
      return !!document.querySelector('.app .main') && !document.querySelector('.auth-card'); }, null, 15000);
    if (process.env.SETTINGS_LATE_FRAME) await b.evaluate((ms) => {
      const start = Document.prototype.startViewTransition;
      document.startViewTransition = (update) => start.call(document, async () => { await update(); await new Promise(r => setTimeout(r, ms)); });
    }, Number(process.env.SETTINGS_LATE_FRAME));
    hold = true;
    await b.evaluate(() => { location.hash = '#/settings'; });
    const got = await until(() => document.querySelector('.main .panel') && document.querySelectorAll('.settings-index button').length > 1, null, 4000) && await settings();
    is(`${w}: Settings is centred in the main area`, true, !!got && Math.abs(got.off) <= 2 ? true : got && `off by ${got.off}`);
    is(`${w}: ...a page of its own width, not a column against the sidebar`, true, !!got && got.width >= 900 && got.left > 40 ? true : got && `${got.width} wide, ${got.left} from the left`);
    is(`${w}: ...with an index of its sections beside them`, true, !!got && got.index.length >= 3 && got.index[0] === 'Language' && got.beside ? true : got && got.index.join(' / '));
    await b.evaluate(() => { document.querySelector('.main').scrollTop = 0; });
    for (let i = 0; i < 100 && !held.length; i++) await sleep(40);
    // press.mjs, not pressAt above: that one is for pressing WHILE something moves, and this tap
    // has to wait until it can reach its button. A missed tap is its own row.
    is(`${w}: ...the tap on About lands`, true, await press(b, '.settings-index button', 'About', { scroll: false }));
    const moving = await until(() => document.querySelector('.main').scrollTop > 0, null, 3000);
    const n = held.length, tall = await b.evaluate(() => document.querySelector('.main').scrollHeight);
    letGo();
    const grew = await until((was) => document.querySelector('.main').scrollHeight > was, tall, 4000);
    await settled();
    const about = await index();
    is(`${w}: ...(Connected apps' read held until that tap has moved the page)`, true, n >= 1 && !!moving && !!grew ? true : `${n} held, moving ${!!moving}, grew ${!!grew}`);
    is(`${w}: ...a tap on one takes the page to it, and marks it`, 'About', about.on === 'About' && about.seen.includes('About') ? 'About' : JSON.stringify(about));
    await b.evaluate(() => { document.querySelector('.main').scrollTop = 0; });
    await settled();
    is(`${w}: ...the tap on Notifications lands`, true, await press(b, '.settings-index button', 'Notifications', { scroll: false }));
    await sleep(100); await settled();
    const note = await index();
    is(`${w}: ...a tap on one the page cannot bring to the top marks that one, not the last`, 'Notifications',
      note.on === 'Notifications' && note.seen.includes('Notifications') && note.end ? 'Notifications' : JSON.stringify(note));
    await wheel(-300); await sleep(100); await settled();
    const up = await index();
    is(`${w}: ...a scroll of the person's own takes the mark back from the tap`, true, !up.end && up.on === up.top ? true : JSON.stringify(up));
    await wheel(3000); await sleep(100); await settled();
    const foot = await index();
    is(`${w}: ...and a scroll to the very end marks the last section`, 'About', foot.end ? foot.on : JSON.stringify(foot));
  }
  off(); letGo();
  await b.evaluate(() => { delete document.startViewTransition; });
  await b.call('Fetch.disable');
  await b.call('Network.setBypassServiceWorker', { bypass: false });
  await b.viewport(390, 844);
  await b.evaluate(() => { location.hash = '#/settings'; });
  await until(() => !!document.querySelector('.main .panel'), null, 4000);
  const phone = await settings();
  is('390: Settings on a phone is the column it was, with no index', true, !!phone && phone.index.length === 0 && Math.abs(phone.panel - phone.room) <= 1 ? true : phone && `${phone.panel} of ${phone.room}, index ${phone.index.length}`);
  await b.evaluate(() => { location.hash = '#/p/acme-api/s/api-fix'; });
  await b.evaluate(() => localStorage.removeItem('gf.fixture.attach'));
}
