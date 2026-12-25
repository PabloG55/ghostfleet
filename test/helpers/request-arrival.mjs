// Shared by phone-check and the team demo: an arrival, not a fixture already on screen.
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from '../../lib/browser.mjs';

export async function requestArrivals({ b, is, go, app = 'phone', readonly = false, shots = '' }) {
  const until = async (fn, ...args) => {
    for (let i = 0; i < 80; i++) { if (await b.evaluate(fn, ...args)) return true; await sleep(100); }
    return false;
  };
  const rects = () => b.evaluate(() => ['.session > .tabs', '.session > .chat', '.session > .composer', '.composer .mic-btn', '.composer button[type=submit]'].map(s => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r ? [r.x, r.y, r.width, r.height].map(x => Math.round(x * 100) / 100) : null;
  }));
  const count = () => b.evaluate(async a => a === 'phone'
    ? (await import(location.origin + '/api.js')).auditLog().filter(r => r.tool === 'fleet_answer').length
    : window.__answers.length, app);
  // A press is aimed where the thing STANDS. A sheet rises its own height as it opens (ui.css
  // sheet-up), so a point read while it rises is below the option by the time the press lands a
  // round trip later, and the press found nothing. A finger aims at what it sees, in the frame it
  // touches; this waits for what it aims at to arrive, then reads it.
  const click = async (sel) => {
    await b.evaluate(s => { const anims = []; for (let n = document.querySelector(s); n; n = n.parentElement)
      anims.push(...n.getAnimations().filter(a => a.effect?.target === n && a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity));
      return Promise.all(anims.map(a => a.finished.catch(() => {}))).then(() => true); }, sel);
    const p = await b.evaluate(s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
    if (!p) return;
    await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p });
    await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p });
    await sleep(150);
  };
  // A request that has just come up takes no answer yet (web/ui/ui.jsx useStill). The rows here are
  // about one that is answered on purpose, so they wait as its reader would; asks-wait-check.mjs is
  // where the wait itself is asked about.
  const ready = () => until(() => { const n = [...document.querySelectorAll('.modal .ask :is(.opt, button[type=submit])')];
    return n.length > 0 && n.every(x => x.getAttribute('aria-disabled') !== 'true'); });
  const shot = async (w, state) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${app}-${w}-${readonly ? 'readonly-' : ''}${state}.png`), Buffer.from(data, 'base64'));
  };
  const install = () => {
      window.__arrive = null;
      window.__answers = [];
      if (window.__arrivalFetch) return;
      const real = window.fetch.bind(window); window.__arrivalFetch = true;
      window.fetch = async (url, opts) => {
        const u = String(url);
        if (u.includes('/api/act') && opts?.body) {
          const v = JSON.parse(opts.body);
          if (v.tool === 'fleet_answer') window.__answers.push(v.args);
        }
        const r = await real(url, opts);
        if (u.includes('grid-acme-api.json') && window.__quota) {
          const j = await r.json();
          j.cards = j.cards.map(c => c.name === 'rate-limit' ? { ...c, status: 'limit', limit_at: 2000000000 } : c);
          return new Response(JSON.stringify(j), { status: r.status });
        }
        if (/pane.*(?:json|session=)/.test(u)) {
          // A ghost has no captured pane in fixture mode, so its file is missing: a prompt still arrives.
          const j = r.ok ? await r.json() : {};
          window.__originalPrompt = j.prompt || window.__originalPrompt;
          return new Response(JSON.stringify({ ...j, prompt: window.__arrive }), { status: r.ok || window.__arrive ? 200 : r.status });
        }
        return r;
      };
  };
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${install.toString()})()` });
  for (const w of [390, 320, 1280]) {
    await b.viewport(w, 844);
    await b.evaluate(install);
    // Start a new session view with the empty pane fixture already installed.
    await b.evaluate(() => { location.hash = '#/'; });
    await until(() => !document.querySelector('.session'));
    await go();
    await until(() => !!document.querySelector('.session .chat .msg'));
    // Let the pane poll observe the empty fixture, then settle fonts and layout.
    await sleep(2800);
    await b.evaluate(() => document.querySelector('.modal .x')?.click());
    await b.evaluate(() => document.fonts.ready.then(() => 0));
    // A nonempty draft makes the disabled Send assertion meaningful, without a key press.
    await b.evaluate(() => {
      const input = document.querySelector('.composer textarea');
      input.value = 'Keep this draft'; input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const before = await rects();
    const inputBox = await b.evaluate(() => { const r = document.querySelector('.composer textarea').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    const sentAtStart = await count();
    const n = `${app} ${w}${readonly ? ' read-only' : ''}: request arrival`;
    is(`${n}: starts with the measured surfaces and fixed speak and Send slots`, true, before.every(Boolean));
    is(`${n}: starts with no pending request`, false, await b.evaluate(() => !!document.querySelector('.session .request-return, .session [role=dialog]')));
    await shot(w, 'before');
    await b.evaluate(() => { window.__arrive = { ...window.__originalPrompt, fingerprint: window.__originalPrompt.fingerprint }; });
    const opened = await until(() => !!document.querySelector('[role=dialog] .ask'));
    is(`${n}: opens a dialog`, true, opened);
    // Staging's shared sheet slides in. Measure and photograph its settled position.
    if (opened) await b.evaluate(async () => {
      await Promise.all(document.querySelector('[role=dialog]').getAnimations().map(a => a.finished));
      return true;
    });
    is(`${n}: tabs, chat, composer, speak and Send stay put`, before, await rects());
    is(`${n}: every chat bubble retains its play button`, true, await b.evaluate(() => {
      const messages = [...document.querySelectorAll('.chat .msg')];
      return messages.length > 0 && messages.every(n => !!n.querySelector('.read-btn'));
    }));
    await shot(w, 'open');
    if (!opened) { await b.evaluate(() => { window.__arrive = null; }); continue; }
    is(`${n}: choices share both edges in one column`, true, await b.evaluate(() => {
      const opts = [...document.querySelectorAll('.modal .ask .opt')].map(n => n.getBoundingClientRect());
      const box = document.querySelector('.modal .ask-opts').getBoundingClientRect();
      return opts.length === 3 && opts.every((r, i) => Math.abs(r.left - box.left) < .5 && Math.abs(r.right - box.right) < .5 && (!i || r.top >= opts[i - 1].bottom));
    }));
    is(`${n}: automatic focus is on the dialog container`, true, await until(() => document.activeElement === document.querySelector('.modal[tabindex="-1"]')));
    is(`${n}: arrival gives the X no visible focus ring`, true, await b.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.modal .x'));
      return (s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0) && s.boxShadow === 'none';
    }));
    is(`${n}: phone sheet or centred desktop modal`, true, await b.evaluate(() => {
      const r = document.querySelector('[role=dialog]').getBoundingClientRect();
      return innerWidth <= 900 ? Math.abs(r.bottom - innerHeight) < 2 : Math.abs(r.x + r.width / 2 - innerWidth / 2) < 2 && Math.abs(r.y + r.height / 2 - innerHeight / 2) < 2;
    }));
    await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    is(`${n}: Tab gives the X its keyboard ring`, true, await until(() => {
      const x = document.querySelector('.modal .x');
      return document.activeElement === x && x.matches(':focus-visible') && getComputedStyle(x).boxShadow !== 'none';
    }));
    await click('.modal .x');
    is(`${n}: X closes without answering`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
    is(`${n}: reserved button remains`, true, await b.evaluate(() => !!document.querySelector('.request-return')));
    is(`${n}: dismissal leaves the layout put`, before, await rects());
    is(`${n}: the return button exactly fills the input box`, inputBox, await b.evaluate(() => { const r = document.querySelector('.request-return').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    is(`${n}: the return button has its request colour, icon and pointer`, true, await b.evaluate(() => {
      const n = document.querySelector('.request-return'), s = getComputedStyle(n);
      const yellow = document.createElement('span'); yellow.style.color = 'var(--yellow)'; n.append(yellow);
      const colour = getComputedStyle(yellow).color; yellow.remove();
      return s.color === colour && s.cursor === 'pointer' && !!n.querySelector('svg');
    }));
    is(`${n}: pending requests disable Send even with a draft`, true, await b.evaluate(() => document.querySelector('.composer button[type=submit]').disabled));
    await shot(w, 'closed');
    if (shots && app === 'phone' && w === 390) {
      const scroll = await b.evaluate(() => {
        const chat = document.querySelector('.chat'), previous = chat.scrollTop;
        chat.scrollTop = 0;
        return previous;
      });
      await shot(w, 'pending-voice');
      await b.evaluate(top => { document.querySelector('.chat').scrollTop = top; }, scroll);
    }
    await sleep(2800);
    is(`${n}: the same poll does not reopen it`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
    const route = await b.evaluate(() => location.hash);
    await b.evaluate(() => { location.hash = '#/'; });
    await sleep(250);
    await b.evaluate(h => { location.hash = h; }, route);
    await until(() => !!document.querySelector('.request-return'));
    is(`${n}: returning to the session preserves dismissal`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
    await click('.request-return');
    is(`${n}: button reopens it`, true, await b.evaluate(() => !!document.querySelector('[role=dialog] .ask')));
    await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(100);
    is(`${n}: Esc dismisses it`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
    await click('.request-return');
    for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, x: 4, y: 4, button: 'left', clickCount: 1 });
    await sleep(100);
    is(`${n}: a press beside it dismisses it`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
    await b.evaluate(() => { window.__arrive = { ...window.__originalPrompt, fingerprint: 'next-request' }; });
    is(`${n}: a different request opens automatically`, true, await until(() => !!document.querySelector('[role=dialog] .ask')));
    // Pressed in the same breath as it is seen: nobody has read it, so it answers nothing and stays.
    is(`${n}: a press on one that has just come up answers nothing`, ['true', sentAtStart, true], [
      await b.evaluate(() => { const o = document.querySelector('[role=dialog] .ask .opt'); o.click(); return o.getAttribute('aria-disabled'); }),
      await sleep(150).then(count), await b.evaluate(() => !!document.querySelector('[role=dialog] .ask'))]);
    await b.evaluate(() => { window.__arrive = null; });
    is(`${n}: a remote answer closes the open dialog`, true, await until(() => !document.querySelector('[role=dialog]') && !document.querySelector('.request-return')));
    await b.evaluate(() => { window.__arrive = window.__originalPrompt; });
    await until(() => !!document.querySelector('[role=dialog] .ask'));
    is(`${n}: dismissal never sends an answer`, sentAtStart, await count());
    if (readonly) {
      is(`${n}: choices cannot answer`, true, await b.evaluate(() => [...document.querySelectorAll('.ask .opt')].every(x => x.disabled)));
      await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '3', code: 'Digit3', windowsVirtualKeyCode: 51 });
      is(`${n}: a read-only number key sends nothing`, sentAtStart, await count());
    } else {
      const sentBefore = await count();
      await ready();
      if (w === 1280) {
        await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '3', code: 'Digit3', windowsVirtualKeyCode: 51 });
      }
      else await click('.ask .opt:last-child');
      await until(() => !document.querySelector('[role=dialog]'));
      is(`${n}: answer closes it`, false, await b.evaluate(() => !!document.querySelector('[role=dialog]')));
      is(`${n}: answer sent exactly once`, sentBefore + 1, await count());
      is(`${n}: the original answer payload is retained`, ['3', false, await b.evaluate(() => window.__originalPrompt.fingerprint)], await b.evaluate(async a => {
        const v = a === 'phone' ? (await import(location.origin + '/api.js')).auditLog().filter(r => r.tool === 'fleet_answer')[0]?.args : window.__answers.at(-1);
        return v && [v.text, v.no_enter, v.expect];
      }, app));
    }
    await b.evaluate(() => { window.__arrive = null; });
    await until(() => !document.querySelector('[role=dialog]') && !document.querySelector('.request-return'));
    is(`${n}: moving on removes the request`, false, await b.evaluate(() => !!document.querySelector('[role=dialog], .request-return')));
  }
  if (app !== 'phone') return;
  for (const w of [390, 1280]) {
    await b.viewport(w, 844);
    await sleep(200);
    const before = await rects();
    await b.evaluate(() => { window.__arrive = { kind: 'question', fingerprint: 'release-question', question: 'Which project should ship first?', typing: true }; });
    is(`${w}: an agent question opens a dialog`, true, await until(() => !!document.querySelector('.modal .ask.question')));
    is(`${w}: a question leaves the layout put`, before, await rects());
    await click('.ask input');
    await b.call('Input.insertText', { text: 'acme-api' });
    await click('.modal .x');
    await click('.request-return');
    is(`${w}: a dismissed question keeps the draft`, 'acme-api', await b.evaluate(() => document.querySelector('.ask input')?.value));
    await shot(w, 'question');
    is(`${w}: the question submit is usable`, true, await b.evaluate(() => { const b = document.querySelector('.ask button[type=submit]'), r = b?.getBoundingClientRect(); return !!b && !b.disabled && r.right <= innerWidth && r.bottom <= innerHeight || (b && { disabled: b.disabled, rect: r.toJSON() }); }));
    await ready();
    await click('.ask button[type=submit]');
    await until(() => !document.querySelector('[role=dialog]'));
    is(`${w}: the typed answer keeps its payload`, ['acme-api', false, 'release-question'], await b.evaluate(async () => {
      const a = (await import(location.origin + '/api.js')).auditLog().filter(r => r.tool === 'fleet_answer')[0]?.args;
      return a && [a.text, a.no_enter, a.expect];
    }));
    await b.evaluate(() => { window.__arrive = null; });
    await until(() => !document.querySelector('.request-return'));
    // CLAUDE'S BYPASS CONSENT, as the server reads it: the question it scrapes is the docs link under
    // the warning. The box said only that URL over "No, exit" and "Yes, I accept"; it says what the
    // choice means instead, offers the link as a link, and still sends the option the person picked.
    await b.evaluate(() => { window.__arrive = { kind: 'menu', screen: 'bypass', fingerprint: 'bypass-consent', question: 'https://code.claude.com/docs/en/security',
      options: [{ n: '1', label: 'No, exit' }, { n: '2', label: 'Yes, I accept' }] }; });
    is(`${w}: the bypass consent opens a dialog`, true, await until(() => !!document.querySelector('.modal .ask.question')));
    is(`${w}: ...saying what it means, not the scraped link`, [true, false], await b.evaluate(() => {
      const t = document.querySelector('.modal .ask').innerText;
      return [/without asking you before each step/.test(t), /https?:\/\//.test(t)];
    }));
    is(`${w}: ...with the link to read more`, 'https://code.claude.com/docs/en/security',
       await b.evaluate(() => document.querySelector('.modal .ask a[target=_blank]')?.getAttribute('href') || null));
    // Three lines longer than a scraped question, so: both choices still on screen once it settles.
    await b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => true));
    is(`${w}: ...with both choices on screen`, true, await b.evaluate(() => {
      const r = [...document.querySelectorAll('.modal .ask .opt')].map(e => e.getBoundingClientRect());
      return r.length === 2 && r.every(x => x.top >= 0 && x.bottom <= innerHeight && x.right <= innerWidth) || r.map(x => x.toJSON());
    }));
    await shot(w, 'bypass');
    await ready();
    await b.evaluate(() => { const o = [...document.querySelectorAll('.modal .ask .opt')].find(e => /Yes, I accept/.test(e.textContent)); o?.click(); });
    await until(() => !document.querySelector('[role=dialog]'));
    is(`${w}: ...and 'Yes, I accept' is what is sent`, ['2', true, 'bypass-consent'], await b.evaluate(async () => {
      const a = (await import(location.origin + '/api.js')).auditLog().filter(r => r.tool === 'fleet_answer')[0]?.args;
      return a && [a.text, a.no_enter, a.expect];
    }));
    await b.evaluate(() => { window.__arrive = null; });
    await until(() => !document.querySelector('.request-return'));
    // In a ghost's chat the words are about the ghost: it is its own Ask me first rules, not Claude,
    // that decide what it stops for.
    await b.evaluate(() => { location.hash = '#/ghosts/steady-heron'; });
    await until(() => !!document.querySelector('.session'));
    await b.evaluate(() => { window.__arrive = { kind: 'menu', screen: 'bypass', fingerprint: 'bypass-ghost', question: 'https://code.claude.com/docs/en/security',
      options: [{ n: '1', label: 'No, exit' }, { n: '2', label: 'Yes, I accept' }] }; });
    is(`${w}: in a ghost's chat the consent names the ghost and its rules`, [true, true, false], await until(() => !!document.querySelector('.modal .ask.question'))
      && await b.evaluate(() => { const t = document.querySelector('.modal .ask').innerText;
        return [/^Steady Heron will work without Claude asking you/m.test(t), /Ask me first/.test(t), /https?:\/\//.test(t)]; }));
    await b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => true));
    await shot(w, 'bypass-ghost');
    await b.evaluate(() => { window.__arrive = null; });
    await until(() => !document.querySelector('[role=dialog], .request-return'));
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/rate-limit'; });
    await sleep(3300);
    const quotaBefore = await rects();
    await b.evaluate(() => { window.__quota = true; });
    is(`${w}: a quota notice opens a dialog`, true, await until(() => !!document.querySelector('.modal .ask.limit')));
    is(`${w}: a quota notice leaves the layout put`, quotaBefore, await rects());
    await click('.modal .x');
    is(`${w}: quota has a reserved way back`, true, await b.evaluate(() => !!document.querySelector('.request-return')));
    await click('.request-return');
    await b.evaluate(() => { window.__quota = false; });
    is(`${w}: the quota dialog closes when cleared`, true, await until(() => !document.querySelector('[role=dialog], .request-return')));
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/api-fix'; });
    await sleep(2800);
  }
}
