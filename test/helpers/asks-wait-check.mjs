// A TAP NOBODY AIMED NEVER ANSWERS A REQUEST (web/ui/ui.jsx useStill), in a headless Chrome at
// 390x844 with touch and at 1280x800 with a mouse, over the demo data.
//
// WHAT IT IS FOR. A request that comes up under a finger already tapping put its Yes under that
// finger, live at once. Measured on the client before the wait: 90 taps on one spot in the list
// answered the first request and then the one that moved up into its place, an unread `git push`,
// and the chat and the assistant's proposals did the same. So every scenario here is the same
// finger: 45 presses, 65 ms apart (90 where a toast lies over it), on the one point where the first
// Yes stands, and what is read is the list of answers the demo backend recorded.
//   - the list ("N waiting for your OK"): the first is answered, the one that moves up is not;
//   - the list, a refused answer: its line moves what is under it, so every card waits again;
//   - the list on a phone, answered under the spot where the toast comes: the next one is not answered
//     when the toast goes;
//   - the chat: a sheet that opens by itself under the taps is not answered; nor is the request that
//     comes after the one just answered; nor the one that takes the place of an open one, a second
//     after it did (the longer of the two waits);
//   - the assistant's proposals: the same two, on arrival and after one is answered;
//   - and the other direction each time: the finger stops, the owner reads, and ONE tap gives
//     exactly one answer, the right one. A wait that never ended would pass every row above.
//   - the new answers are not ready in the very commit that draws them, read by a MutationObserver
//     (which runs before the paint), and they look and announce as not ready;
//   - a press on the card that is not on an answer starts the wait again too;
//   - Enter on a focused answer is a tap like any other.
//
// AT 1280 ONLY THE FOCUSED YES IS ASKED, with the page's errors: only a mouse is told that an answer waits. Every
// other row said there what it says at 390, in each of nine faults put into the wait.
//
// THE PRESSES ARE REAL (CDP input, so the page hit-tests them and a pointerdown comes first), and
// THEIR OWN GAPS ARE MEASURED IN THE PAGE. On a machine that stalls, a finger that paused for longer
// than the wait is a deliberate tap and is rightly answered; such a run is thrown away and made
// again, up to three times, rather than reported as the fault.
//
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (<place>-<width>-<waiting|ready>.png), if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const TAPS = 45, EVERY_MS = 65;
// Where a toast lies over the finger for 3.5 s, it has to be tapping still when that goes. 45 taps end under the toast,
// and the row stayed green with a press that starts no wait again, which is the fault it alone sees in the list.
const TOAST_TAPS = 90;
// A gap this long between two presses is a finger that paused, for the shorter wait (700 ms).
const PAUSED_MS = 600;

// One height each, and more of them than the sheet has room for: one that is answered leaves the
// sheet the same height, so the next stands exactly where it stood. A sheet with room to spare gets
// shorter, and the finger is beside it.
const OPTIONS = [{ n: '1', label: 'Yes' }, { n: '2', label: 'No, and tell Claude what to do differently (esc)' }];
const dialog = (command, fingerprint) => ({ kind: 'permission', agent: 'claude', tool: 'Bash command', command, question: 'Do you want to proceed?', options: OPTIONS, fingerprint });
const A = dialog('pnpm test', 'wait-a'), B = dialog('git push', 'wait-b');
const ASKS = [['acme-api', 'api-fix', A], ['acme-api', 'docs-pass', B],
  ...['acme-api', 'acme-web', 'toolbox', 'billing-svc', 'scratch'].map((p, i) => [p, 'master', dialog(`pnpm lint ${i}`, `wait-more-${i}`)])]
  .map(([project, session, prompt], i) => ({ project, session, since_ago: 480 - i * 60, prompt }));
const PENDING = ['P1AA', 'P2BB', ...Array.from({ length: 22 }, (_, i) => `M${10 + i}X`)].map((id) => ({ id, tool: 'fleet_stop', summary: 'stop toolbox/master', ts: 1787355120000, granted: null }));

// In the page before any of its own code: the demo data this check needs in place of the shipped
// one, and a record of every press and of the first state each request was drawn in.
const install = () => {
  const real = window.fetch.bind(window);
  const S = window.__wait = { asks: [], pending: [], prompt: null, next: {}, hold: false, presses: [], drawn: {}, jam: 0 };
  try { Object.assign(S, JSON.parse(sessionStorage.getItem('wait.stub') || '{}')); } catch {}
  const log = (tool) => (window.__fixtureAudit?.() || []).filter(r => r.tool === tool).map(r => r.args).reverse();
  S.answers = () => [...log('fleet_answer').map(a => `${a.expect}=${a.text}`), ...log('jarvis_confirm').map(a => `${a.id}=${a.answer}`)];
  window.fetch = async (url, opts) => {
    const u = String(url);
    const json = (j) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    if (/fixtures\/asks\.json/.test(u)) return json({ ok: true, asks: S.asks });
    if (/fixtures\/jarvis\.json/.test(u)) { while (S.hold) await new Promise(r => setTimeout(r, 50)); return json({ ...await (await real(url, opts)).json(), pending: S.pending }); }
    if (/fixtures\/pane-acme-api-api-fix\.json/.test(u)) {
      S.paneAt = performance.now();
      // The dialog that follows the one just answered, as a session's next tool call would.
      const last = log('fleet_answer').at(-1);
      if (last && S.next[last.expect] !== undefined) { S.prompt = S.next[last.expect]; delete S.next[last.expect]; }
      return json({ ...await (await real(url, opts)).json(), prompt: S.prompt });
    }
    return real(url, opts);
  };
  // THE FINGER IS HELD UP WHERE THERE IS NO SHEET UNDER IT, AND THAT IS DECIDED AS IT LANDS. One answer
  // closes the sheet and the next one rises, so what was there when a press was sent is not what it finds:
  // on a slow machine it found the scrim around a sheet still on its way up, which closes it unread, and
  // the row after it waited for buttons that were not coming (12 runs of 14 with the page slowed six
  // times). First in line, so nothing in the page hears of a press that was never made.
  const beside = (n) => !n.closest?.('[role=dialog]') && (n.classList?.contains('scrim') || !document.querySelector('[role=dialog]'));
  for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend', 'mousedown', 'mouseup', 'click']) {
    addEventListener(type, (e) => { if (S.drumming && beside(e.target)) { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); } }, { capture: true, passive: false });
  }
  addEventListener('pointerdown', () => S.presses.push(performance.now()), true);
  // Whether an answer takes a tap, as the page itself says it: neither disabled nor announced so.
  S.live = (n) => !n.disabled && n.getAttribute('aria-disabled') !== 'true';
  S.buttons = () => [...document.querySelectorAll('[role=dialog] :is(.ask .opt, .as-ask button)')];
  const look = () => {
    // The moment the answers on screen are ready, kept for the row that times it from a press.
    const on = S.buttons().length > 0 && S.buttons().every(S.live);
    if (on && !S.on) S.liveAt = performance.now();
    S.on = on;
    for (const card of document.querySelectorAll('[role=dialog] :is(.ask, .as-ask)')) {
      const id = card.querySelector('.ask-cmd, small')?.textContent.trim(), top = card === document.querySelector('[role=dialog] :is(.ask, .as-ask)');
      const key = `${id}${top ? ' on top' : ''}`;
      if (!id || S.drawn[key]) continue;
      const at = performance.now();
      S.drawn[key] = { at, live: [...card.querySelectorAll('.opt, .as-ask-btns button')].filter(S.live).length };
      if (S.jam) { const ms = S.jam; S.jam = 0; queueMicrotask(() => { while (performance.now() - at < ms); }); }
    }
  };
  // Noted as the sheet is put in the page, before the hook starts counting, so that a wait timed from
  // here never reads less than it was, however late the first frame comes (ghost-wait-check.mjs, where one
  // of 1500 ms read 1433). `jam` holds that frame back, so that the row that times a wait has a late one.
  const put = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function (n, r) { const o = put.call(this, n, r); if (n.isConnected && n.querySelector?.('[role=dialog]')) look(); return o; };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] });
};

const srv = await serveDir(WEB);
let b = null;
try {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]]) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile: touch }));
    if (touch) await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 120; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(50); } return null; };
    const still = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // A clean page each time, in English, past the lock, with `stub` in place of the demo data.
    const load = async (stub, route = '/', refusal = '') => {
      await b.call('Page.navigate', { url: srv.base + '/' });
      await until(() => document.readyState === 'complete');
      await b.evaluate((s, n) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); sessionStorage.setItem('wait.stub', s);
        if (n) localStorage.setItem('gf.fixture.answerRefusal', n); return true; }, JSON.stringify(stub), refusal);
      await b.call('Page.navigate', { url: srv.base + '/' });
      const lock = esc(en['lock.bypass']);
      await until((r) => [...document.querySelectorAll('.auth-card button')].some(e => new RegExp(r, 'i').test(e.textContent)), lock);
      await b.evaluate((r) => { [...document.querySelectorAll('.auth-card button')].find(e => new RegExp(r, 'i').test(e.textContent))?.click(); return true; }, lock);
      await until(() => !!document.querySelector('.app'));
      if (route !== '/') await b.evaluate((r) => { location.hash = r; return true; }, route);
    };
    const tap = async (p) => {
      if (touch) {
        await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
        await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    };
    // The finger that does not stop, over 45 beats or as many as it is told. It is held up (`drumming`, in the page) while no
    // dialog is open (between two sheets on the first page it would land on the map and leave for another
    // page) and while the point is beside the dialog (a phone's sheet as it rises: a press there closes it
    // unread). Everything else it presses, a toast that lies over the dialog included.
    //   `false` when a press came long enough after the one before it, or after the request it landed
    // on was drawn, to be a deliberate one. `aimed`: the first press is, by the scenario.
    const drum = async (p, { aimed = false, taps = TAPS } = {}) => {
      await b.evaluate(() => { __wait.presses.length = 0; __wait.drumming = true; return true; });
      for (let i = 0; i < taps; i++) {
        const t0 = Date.now();
        await tap(p);
        await sleep(Math.max(0, EVERY_MS - (Date.now() - t0)));
      }
      return await b.evaluate((max, first) => {
        __wait.drumming = false;
        const drawn = Object.values(__wait.drawn).map(d => d.at), at = __wait.presses;
        return (at.length >= 20 || !document.querySelector('[role=dialog]')) && at.length > 0 && at.every((t, i) => (first && !i) || t - Math.max(at[i - 1] || 0, ...drawn.filter(d => d <= t)) < max);
      }, PAUSED_MS, aimed);
    };
    const answers = () => b.evaluate(() => __wait.answers());
    const drawn = (key) => b.evaluate((k) => __wait.drawn[k]?.live ?? 'never drawn', key);
    // The middle of the first answer on screen, once nothing is moving.
    const first = async () => { await still(); return b.evaluate(() => { const r = __wait.buttons()[0]?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }); };
    const ready = () => until(() => { const n = __wait.buttons(); return n.length > 0 && n.every(__wait.live); });
    // The finger stops, the owner reads what is there, and taps once.
    const deliberate = async () => {
      if (!await ready()) return `never ready: ${await b.evaluate(() => `${document.querySelector('[role=dialog]') ? 'a dialog' : 'no dialog'}, ${__wait.buttons().length} answers, ${__wait.buttons().filter(__wait.live).length} ready, at ${location.hash || '#/'}`)}`;
      const p = await first();
      if (!p) return 'no answer to press';
      const was = (await answers()).length;
      await tap(p); await sleep(400);
      return (await answers()).slice(was);
    };
    const shot = async (name) => { const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64')); };
    // Both states of what is open now. Presses that never stop hold the wait while it is pictured.
    const picture = async (name) => {
      if (!shots) return;
      await ready(); await still(); await shot(`${name}-${w}-ready`);
    };
    const pictureWaiting = async (name) => {
      if (!shots) return;
      await b.evaluate(() => { __wait.keep = setInterval(() => dispatchEvent(new PointerEvent('pointerdown')), 100); return true; });
      await still(); await sleep(150); await shot(`${name}-${w}-waiting`);
      await b.evaluate(() => { clearInterval(__wait.keep); return true; });
    };
    // Runs `go` until the finger in it did not pause, three times at most. It answers null for that.
    const steady = async (go) => { for (let i = 0; i < 3; i++) { const r = await go(); if (r) return r; } return { answered: 'three runs, and a press in each came late enough to be a deliberate one' }; };

    // ── the list on the first page ────────────────────────────────────────────────────────────────
    const openList = async () => {
      await until(() => !!document.querySelector('.asks-fold'));
      await b.evaluate(() => { document.querySelector('.asks-fold').click(); return true; });
      return !!await until(() => __wait.buttons().length > 0);
    };
    if (touch) {
      const n = `${w}, the list`;
      const r = await steady(async () => {
        await load({ asks: ASKS });
        if (!await openList()) return { answered: 'the sheet did not open' };
        const opened = await drawn('pnpm test on top');
        await ready();
        const p = await first();
        if (!await drum(p, { aimed: true })) return null;
        return { opened, answered: await answers(), moved: await drawn('git push on top'), one: await deliberate() };
      });
      is(`${n}: the first request's answers are not ready when it is drawn`, 0, r.opened);
      is(`${n}: ${TAPS} taps on one spot answer the first request and nothing else`, ['wait-a=1'], r.answered);
      is(`${n}: ...and the one that moved up is not ready when it is drawn there`, 0, r.moved);
      is(`${n}: ...then one tap after a pause answers it, once`, ['wait-b=1'], r.one);
    }
    if (touch) {
      // Refused, the first card gains a line, which moves the cards under it (and, in a sheet that
      // stands on the bottom of the screen, the ones above it).
      const n = `${w}, the list, a refused answer`;
      await load({ asks: ASKS }, '/', 'other');
      await openList(); await ready();
      await tap(await first());
      const live = await until(() => (document.querySelector('[role=dialog] .ask-said')?.textContent.trim() ? { n: __wait.buttons().filter(__wait.live).length } : null));
      is(`${n}: no answer on any card is ready when its line comes`, 0, live ? live.n : 'no line');
      is(`${n}: ...and they all are again after the wait`, true, !!await ready());
    }
    if (touch) {
      // An answer at the foot of a phone's screen: the toast that says it went in lies over that very
      // spot for 3.5 s, longer than the wait, and the next request's Yes is under it when it goes. The
      // finger never left, but every press in between was on the toast and not on a card.
      const n = `${w}, the list, an answer the toast lies over`;
      const r = await steady(async () => {
        await load({ asks: ASKS });
        await openList(); await ready(); await still();
        const p = await b.evaluate(() => {
          const yes = [...document.querySelectorAll('[role=dialog] .asks-item')][3].querySelector('.opt'), y = innerHeight - 38;
          const list = (() => { let n = yes; while (n && !(n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; return n; })();
          list.scrollTop += yes.getBoundingClientRect().top + yes.offsetHeight / 2 - y;
          return { x: innerWidth - 100, y };
        });
        const covered = until((q) => !!document.elementFromPoint(q.x, q.y)?.closest('.toast'), p);
        if (!await drum(p, { aimed: true, taps: TOAST_TAPS })) return null;
        return { covered: !!await covered, answered: await answers() };
      });
      is(`${n}: the toast came over the finger, and ${TOAST_TAPS} taps answer that request and not the one under the toast`, [true, ['wait-more-1=1']], [r.covered, r.answered]);
    }
    if (shots) { await load({ asks: ASKS }); await openList(); await pictureWaiting('list'); await picture('list'); }

    // ── the chat ─────────────────────────────────────────────────────────────────────────────────
    const CHAT = '/p/acme-api/s/api-fix';
    const chatOpen = (cmd) => until((c) => document.querySelector('.session [role=dialog] .ask-cmd')?.textContent.trim() === c, cmd);
    // Where the first answer will stand, read from the same dialog in the same chat.
    let spot = null;
    if (touch) { await load({ prompt: A }, CHAT); await chatOpen('pnpm test'); spot = await first(); }
    if (touch) {
      const n = `${w}, a chat sheet that opens by itself`;
      const r = await steady(async () => {
        await load({ prompt: null }, CHAT);
        await until(() => !!document.querySelector('.session .chat .msg'));
        // It comes at the next read of the pane, 2.5 s after the last. The finger starts when that is about to be made: started
        // anywhere in between, the sheet came in the last half second of 45 taps two times in three, and was asked nothing.
        await until(() => performance.now() - __wait.paneAt > 1800);
        await b.evaluate((p) => { __wait.prompt = p; return true; }, B);
        if (!await drum(spot)) return null;
        return { came: await b.evaluate(() => !!__wait.drawn['git push on top']), answered: await answers(), drawn: await drawn('git push on top'), one: await deliberate() };
      });
      is(`${n}: it came up under the taps, with no answer ready when it was drawn`, [true, 0], [r.came, r.drawn]);
      is(`${n}: ...and ${TAPS} taps where its Yes stands answer nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause answers it, once`, ['wait-b=1'], r.one);
    }
    if (touch) {
      const n = `${w}, the chat's next request after an answer`;
      const r = await steady(async () => {
        await load({ prompt: A, next: { 'wait-a': B } }, CHAT);
        await chatOpen('pnpm test'); await ready(); await still();
        if (!await drum(spot, { aimed: true })) return null;
        return { came: await b.evaluate(() => !!__wait.drawn['git push on top']), answered: await answers(), one: await deliberate() };
      });
      is(`${n}: it came up under the taps, and ${TAPS} taps answer the first and nothing else`, [true, ['wait-a=1']], [r.came, r.answered]);
      is(`${n}: ...then one tap after a pause answers it, once`, ['wait-b=1'], r.one);
    }
    if (touch) {
      // Answered at the desk, or withdrawn: the open request becomes another one with no tap at all,
      // and the tap that was meant for the first lands on the second. A second later is still within
      // the wait, which is the longer one because the request under the finger changed.
      const n = `${w}, a chat request replaced by another`;
      const r = await steady(async () => {
        await load({ prompt: A }, CHAT);
        await chatOpen('pnpm test'); await ready(); await still();
        await b.evaluate((p) => { __wait.prompt = p; return true; }, B);
        await chatOpen('git push');
        // Once the new sheet stands: on its way up, what is under the finger is not yet its Yes.
        await still(); await tap(spot); await sleep(150);
        const late = await b.evaluate(() => __wait.presses.at(-1) - __wait.drawn['git push on top'].at > 1300);
        return late ? null : { drawn: await drawn('git push on top'), answered: await answers() };
      });
      is(`${n}: no answer is ready when it is drawn`, 0, r.drawn);
      is(`${n}: the tap that was meant for the first does not answer it`, [], r.answered);
      const again = await b.evaluate(async (p) => {
        const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 20)); };
        await until(() => __wait.buttons().length && __wait.buttons().every(__wait.live));
        delete __wait.drawn['pnpm test on top']; __wait.jam = 150;
        __wait.prompt = p;
        const came = () => __wait.drawn['pnpm test on top']?.at;
        await until(() => came() && __wait.liveAt > came());
        return Math.round(__wait.liveAt - came());
      }, A);
      is(`${n}: it waits 1.5 s, not the 0.7 s of one that arrives on its own`, 'yes', again >= 1490 && again < 6000 ? 'yes' : `no: ${again} ms`);
      is(`${n}: ...then one tap answers the one on screen, once`, ['wait-a=1'], await deliberate());
    }
    if (touch) {
      // Any touch on the card counts, not only one on an answer (which the answer refuses by itself).
      const n = `${w}, a press on the command while the answers wait`;
      const r = await steady(async () => {
        await load({ prompt: null }, CHAT);
        await until(() => !!document.querySelector('.session .chat .msg'));
        await b.evaluate((p) => { __wait.prompt = p; return true; }, A);
        await chatOpen('pnpm test'); await still();
        await tap(await b.evaluate(() => { const r = document.querySelector('[role=dialog] .ask-cmd').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
        await ready();
        return b.evaluate((max) => { const at = __wait.presses.at(-1); return at - __wait.drawn['pnpm test on top'].at < max ? { after: Math.round(__wait.liveAt - at) } : null; }, PAUSED_MS);
      });
      is(`${n}: the 0.7 s are counted again from that press`, 'yes', r.after >= 690 ? 'yes' : `no: ${r.after ?? r.answered} ms after it`);
    }
    {
      const n = `${w}, a chat request's Yes, focused`;
      await load({ prompt: null }, CHAT);
      await until(() => !!document.querySelector('.session .chat .msg'));
      await b.evaluate((p) => { __wait.prompt = p; return true; }, A);
      const enter = async () => { for (const type of ['keyDown', 'keyUp']) await b.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }); };
      await chatOpen('pnpm test');
      const at = await b.evaluate(() => { const n = __wait.buttons()[0]; n.focus(); const s = getComputedStyle(n), r = [document.activeElement === n, __wait.live(n), Number(s.opacity) < 1, s.cursor]; return r; });
      await enter(); await sleep(100);
      is(`${n}: while it waits it keeps the focus, is announced as not ready, is dimmed and says so to a mouse`, [true, false, true, 'not-allowed'], at);
      is(`${n}: Enter on it does not answer`, [], await answers());
      await ready();
      is(`${n}: ready, it is not dimmed`, '1', await b.evaluate(() => { const n = __wait.buttons()[0]; return n ? getComputedStyle(n).opacity : 'gone'; }));
      await enter(); await sleep(400);
      is(`${n}: ...and Enter answers it, once`, ['wait-a=1'], await answers());
    }
    if (shots) { await load({ prompt: A }, CHAT); await chatOpen('pnpm test'); await pictureWaiting('chat'); await picture('chat'); }

    // ── what the assistant wants a yes for ───────────────────────────────────────────────────────
    const proposalsOpen = () => until(() => !!document.querySelector('[role=dialog] .as-ask button'));
    let yes = null;
    if (touch) { await load({ pending: PENDING }); await proposalsOpen(); yes = await first(); }
    if (touch) {
      const n = `${w}, the assistant's proposals, opening by themselves`;
      const r = await steady(async () => {
        await load({ pending: PENDING, hold: true });
        await sleep(600);
        // The read lands a quarter of the way into the taps, so that most of them come after it.
        await b.evaluate(() => { setTimeout(() => { __wait.hold = false; }, 700); return true; });
        if (!await drum(yes)) return null;
        return { came: await b.evaluate(() => !!__wait.drawn['P1AA on top']), answered: await answers(), drawn: await drawn('P1AA on top'), one: await deliberate() };
      });
      is(`${n}: they came up under the taps, with no answer ready when they were drawn`, [true, 0], [r.came, r.drawn]);
      is(`${n}: ...and ${TAPS} taps where the first Yes stands answer nothing`, [], r.answered);
      is(`${n}: ...then one tap after a pause answers the first, once`, ['P1AA=yes'], r.one);
    }
    if (touch) {
      const n = `${w}, the assistant's proposals, one answered`;
      const r = await steady(async () => {
        await load({ pending: PENDING });
        await proposalsOpen(); await ready();
        if (!await drum(await first(), { aimed: true })) return null;
        return { came: await b.evaluate(() => !!__wait.drawn['P2BB on top']), answered: await answers(), one: await deliberate() };
      });
      is(`${n}: the second came up in the first one's place under the taps, and ${TAPS} taps answer the first and nothing else`, [true, ['P1AA=yes']], [r.came, r.answered]);
      is(`${n}: ...then one tap after a pause answers the second, once`, ['P2BB=yes'], r.one);
    }
    if (shots) { await load({ pending: PENDING }); await proposalsOpen(); await pictureWaiting('proposals'); await picture('proposals'); }

    is(`${w}: no page error`, '', errors.join(' | '));
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
}
process.stdout.write(rows.join('\n') + '\n');
