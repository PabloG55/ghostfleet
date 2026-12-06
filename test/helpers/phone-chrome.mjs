// test/helpers/phone-chrome.mjs — what sits around a phone's screen: the lock's one line, and
// nothing floating over the list or the conversation. Run from phone-fit.mjs, section 5.
//
// Reported from the installed iPhone app: the line under the lock's title explained the server's
// answer where only its address was wanted, and the Requests chip and the Assistant button floated
// over the project list and the chat's last message. Both are rows of the ☰ menu now, the menu
// button carries the count of requests waiting on the owner, and a live conversation's Done and
// Stop take the wordmark's place in the top bar. Asked at 393, an iPhone's width.
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from '../../lib/browser.mjs';

const W = 393, H = 852;
const CHAT = '#/p/acme-api/s/docs-pass';
// Two requests, one of them waiting on the owner, as this device keeps them (web/src/tasks.js).
const task = (id, over) => ({ id, at: 1772700000, from: 1772700000, voice: false, session: '', context: '', why: '',
  question: '', options: [], hidden: false, replies: [], live: '', ...over });
const TASKS = [
  task('aaaa00000001', { title: 'check the invoice export', text: 'check the invoice export', project: '', status: 'ask',
    question: 'Which project is this for?', options: ['acme-api', 'acme-web'] }),
  task('aaaa00000002', { title: 'tidy the release notes', text: 'tidy the release notes', project: 'toolbox', status: 'sent' }),
];

export async function phoneChrome({ b, is, until, open, shots = '' }) {
  const shot = async (name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
    const w = await b.evaluate(() => innerWidth);
    fs.writeFileSync(path.join(shots, `${name}-${w}.png`), Buffer.from(data, 'base64'));
  };
  const q = (s) => b.evaluate((x) => !!document.querySelector(x), s);
  const click = (s) => b.evaluate((x) => { const n = document.querySelector(x); n?.click(); return !!n; }, s);
  const lock = () => b.evaluate(() => ({ line: [...document.querySelectorAll('.auth-card .gate-origin')].map(n => n.textContent).join(' | '), origin: location.origin,
    notes: [...document.querySelectorAll('.auth-card .gate-notes p')].map(n => n.textContent.trim()).filter(x => x !== location.origin && !/^Demo data|^Datos de/.test(x)).join(' | ') }));
  const enter = async () => {
    await until(() => [...document.querySelectorAll('.auth-card button')].some(x => /without a passkey/i.test(x.textContent)));
    await b.evaluate(() => [...document.querySelectorAll('.auth-card button')].find(x => /without a passkey/i.test(x.textContent))?.click());
    await until(() => !!document.querySelector('.app'));
  };
  const reload = async () => {
    await b.call('Page.reload', {});
    await sleep(300);
    await until(() => !!document.querySelector('.auth-card .stack'));
    await sleep(300);
  };
  // Anything pinned to the window that lies over the page's own column. The drawer, the toasts
  // (they pass) and the desk's chord line are not furniture.
  const floating = () => b.evaluate(() => {
    const M = document.querySelector('.app .main').getBoundingClientRect();
    return [...document.querySelectorAll('.app *')].filter((n) => {
      if (n.closest('.side, .side-scrim, .toasts, .keyprompt, .main, .topbar')) return false;
      const s = getComputedStyle(n), r = n.getBoundingClientRect();
      return s.position === 'fixed' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
        && r.left < M.right && r.right > M.left && r.top < M.bottom && r.bottom > M.top;
    }).map(n => n.className).join(' | ') || 'nothing';
  });
  const bar = () => b.evaluate(() => {
    const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : 'none'; };
    return ['.topbar', '.topbar .menu-btn', '.topbar-mid', '.topbar-end', '.app .main'].map(box).join(' ');
  });
  const menu = async () => { await click('.topbar .icon-btn'); await until(() => !!document.querySelector('.side.open')); await sleep(350); };

  await b.viewport(W, H);
  await b.evaluate((t) => { localStorage.setItem('gf.tasks', t); localStorage.setItem('gfw.rail', '0'); localStorage.setItem('gfw.asOpen', '0');
    // A fixture machine that hears, and a talk that goes on until it is ended (agent.js PAUSES).
    localStorage.setItem('gf.fixture.hear', 'check the tests'); localStorage.setItem('gfw.pause', '"manual"'); }, JSON.stringify(TASKS));
  await reload();
  const L = await lock();
  is(`${W} the lock's line is the origin and nothing else (demo data)`, L.origin, L.line);
  is('...with no other note beside the demo warning', '', L.notes);
  await shot('lock');
  await enter();

  for (const [name, hash] of [['the projects list', '#/'], ['a project', '#/p/acme-api'], ['a chat', CHAT]]) {
    await open(hash);
    await until(() => !!document.querySelector('.app .main'));
    await sleep(500);
    is(`${W} ${name}, a request waiting: nothing floats over it`, 'nothing', await floating());
    is('...no Requests chip and no assistant launcher', false, await q('.as-dock, .as-launch, .tk-chip.floating'));
    // The demo's own request for a yes opens a sheet on the first page: shut it for the still.
    if (hash === '#/') { await click('.modal .x, .modal header button'); await sleep(400); await shot('list-waiting'); }
    if (hash === CHAT) await shot('chat-waiting');
  }

  const badge = await until(() => { const n = document.querySelector('.topbar .menu-badge'); return n ? { n: n.textContent, red: n.classList.contains('bad'), label: n.closest('button').getAttribute('aria-label') } : null; });
  is(`${W} ☰ shows the waiting count`, '1', badge?.n ?? 'no badge');
  is('...in red', true, !!badge?.red);
  is('...and says it in its name', 'Menu, requests waiting: 1', badge?.label ?? '');
  const withBadge = await bar();
  await b.evaluate(() => { const n = document.querySelector('.topbar .menu-badge'); if (n) n.style.display = 'none'; });
  is('...without changing the size or place of anything in the bar', withBadge, await bar());
  await b.evaluate(() => { const n = document.querySelector('.topbar .menu-badge'); if (n) n.style.display = ''; });

  // A toast still goes above the composer, the one thing the old button's measuring also did for it.
  await b.evaluate(() => document.querySelector('.app .toasts')?.insertAdjacentHTML('beforeend', '<div class="toast" id="pc-toast">Saved</div>'));
  await sleep(200);
  is(`${W} a toast on a chat sits above the composer`, true, await b.evaluate(() => {
    const t = document.getElementById('pc-toast'), c = document.querySelector('.composer');
    return !!t && !!c && t.getBoundingClientRect().bottom <= c.getBoundingClientRect().top;
  }));
  await b.evaluate(() => document.getElementById('pc-toast')?.remove());

  await menu();
  const entries = await b.evaluate(() => ({ tk: document.querySelector('.side .tk-entry')?.textContent.replace(/\s+/g, ' ').trim() ?? 'none', as: document.querySelector('.side .as-entry')?.textContent.replace(/\s+/g, ' ').trim() ?? 'none' }));
  is(`${W} ☰ has a Requests entry with its count and the waiting one`, 'Requests 21', entries.tk);
  is('...and an Assistant entry', 'Assistant', entries.as);
  await shot('menu-open');
  await click('.side .tk-entry');
  is('...the Requests entry opens Requests', true, !!(await until(() => /check the invoice export/.test(document.querySelector('.rail')?.textContent || ''))));
  is('...and shuts the menu', false, await q('.side.open'));
  await click('.rail-head .x');
  await menu();
  await click('.side .as-entry');
  is('...the Assistant entry opens the assistant', true, !!(await until(() => !!document.querySelector('.assistant .console input'))));
  is('...and shuts the menu', false, await q('.side.open'));
  await click('.assistant .as-head .x');

  // Live: started in the assistant's panel over the first page (the sea, which has no card of its
  // own), the panel shut, then carried to a chat.
  const talk = async () => {
    await open('#/');
    await click('.side .as-entry');
    await until(() => !!document.querySelector('.assistant .mic:not(:disabled)'));
    await click('.assistant .mic');
    await until(() => !!document.querySelector('.assistant .stop-all'));
    await click('.assistant .as-head .x');
    await until(() => !document.querySelector('.assistant'));
  };
  await open(CHAT);
  const idle = await bar();
  await talk();
  await open(CHAT);
  const stopHit = () => b.evaluate(() => {
    const n = [...document.querySelectorAll('.topbar .as-live-btn.stop, .side .as-live-btn.stop')].find(x => { const r = x.getBoundingClientRect(); return r.width && r.right > 0 && r.left < innerWidth && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button') === x; });
    return n ? n.getAttribute('aria-label') : 'no Stop to tap';
  });
  is(`${W} live, on a chat: Stop is one tap away`, 'Stop everything', await stopHit());
  is('...with the bar and the page where they were', idle, await bar());
  is('...and still nothing floating over the chat', 'nothing', await floating());
  await shot('assistant-live');
  await click('.topbar .as-live-btn.stop');
  is('...and it stops: the wordmark is back', true, !!(await until(() => !document.querySelector('.as-live') && getComputedStyle(document.querySelector('.topbar .brand')).visibility === 'visible')));

  // A desk has no ☰: the same two rows are in its sidebar, and Stop sits at the end of one.
  await b.viewport(1440, 900);
  await reload();
  await shot('lock');
  await enter();
  await open('#/');
  await sleep(500);
  await click('.modal .x, .modal header button');
  await sleep(400);
  await shot('list-waiting');
  await open(CHAT);
  await sleep(500);
  is('1440 a chat, a request waiting: nothing floats over it', 'nothing', await b.evaluate(() => (document.querySelector('.as-dock, .as-launch, .tk-chip.floating') ? 'a floating control' : 'nothing')));
  is('...the sidebar has both rows', true, await q('.side .tk-entry') && await q('.side .as-entry'));
  await shot('chat-waiting');
  await open('#/');
  const row = () => b.evaluate(() => ['.side .as-row-nav', '.side .tk-entry'].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : 'none'; }).join(' '));
  const rowIdle = await row();
  await talk();
  await open(CHAT);
  is('1440 live, on a chat: Stop is one click away', 'Stop everything', await stopHit());
  is('...in a row that keeps its size', rowIdle, await row());
  await shot('assistant-live');
  await click('.side .as-live-btn.stop');
  await open('#/p/acme-api');
  await click('.side .tk-entry');
  await until(() => !!document.querySelector('.rail'));
  await shot('menu-open');

  await b.evaluate(() => { localStorage.removeItem('gf.tasks'); localStorage.removeItem('gfw.rail'); localStorage.removeItem('gfw.asOpen');
    localStorage.removeItem('gf.fixture.hear'); localStorage.removeItem('gfw.pause'); });
  await b.viewport(W, H);
  await reload();
  await enter();
}
