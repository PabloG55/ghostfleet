// PLAIN WORDS, drawn (web/ui/app.jsx, mode.jsx, session.jsx, phonepair.jsx): the demo backend in a
// headless Chrome at a phone's width and a computer's. What it holds:
//   - somebody new opens on Ghosts, with projects or without, and is not asked: the demo is what a new
//     person sees, with the way to the rest at the foot of the menu, and nothing kept until they switch;
//   - a permission card draws each recognised option as its plain sentence (no key hint, no
//     "accept edits"), an option it does not know under its own label, and a tap sends the option's
//     own number whatever the label says; a question with four answers shows four different ones;
//   - Connect a phone's missing reason is a sentence with no command in it, and "How to fix it on
//     the computer" opens a sheet that has the command.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put
// the screenshots, if anywhere.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launch, serveDir, sleep, bypassWorker } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const W = { en, es };
// A words table's text as a pattern source (the page runs the pattern, so it gets the source, not the table).
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const srv = await serveDir(WEB);
let browser;
try {
  browser = await launch({ width: 390, height: 844, scale: 1, mobile: true });
  await bypassWorker(browser);
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.port === '${new URL(srv.base).port}') {
    localStorage.setItem('gf.base', 'fixtures');
    const q = new URLSearchParams(location.search);
    window.__calls = [];
    const real = window.fetch.bind(window);
    const json = (v) => Promise.resolve(new Response(JSON.stringify(v), { status: 200 }));
    window.fetch = (url, opts) => {
      const u = String(url);
      if (u.includes('/fixtures/projects.json') && q.get('empty') === '1')
        return real(url, opts).then(r => r.json()).then(j => new Response(JSON.stringify({ ...j, projects: [] }), { status: 200 }));
      if (u.includes('/fixtures/pane-acme-api-api-fix.json') && q.get('extra'))
        return real(url, opts).then(r => r.json()).then(j => {
          j.prompt.options = q.get('extra').includes('|') ? q.get('extra').split('|').map((label, i) => ({ n: String(i + 1), label }))
            : [...j.prompt.options, { n: j.prompt.options.length + 1, label: q.get('extra') }];
          return new Response(JSON.stringify(j), { status: 200 });
        });
      if (u.includes('/fixtures/ghosts.json') && q.get('states') === '1')
        return real(url, opts).then(r => r.json()).then(j => {
          const [a, b, c] = j.ghosts, st = ['working', 'ready', 'idle', 'asleep'];
          j.ghosts = [{ ...a, status: st[0] }, { ...b, status: st[1] }, { ...a, name: 'Calm Finch', slug: 'calm-finch', principal: false, status: st[2], color: 'amber' }, { ...c, status: st[3] }];
          return new Response(JSON.stringify(j), { status: 200 });
        });
      if (u.includes('/api/verb')) {
        const b = JSON.parse(opts.body);
        window.__calls.push({ tool: b.tool, text: b.args && b.args.text });
        return json({ ok: true, text: 'sent' });
      }
      return real(url, opts);
    };
    }` });
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const until = async (fn, n = 60) => { for (let i = 0; i < n; i++) { if (await browser.evaluate(fn)) return true; await sleep(100); } return false; };
  const unlock = () => until(() => {
    const b = [...document.querySelectorAll('.auth-card button')].find(b => /^(continue without|continuar sin)/i.test(b.textContent.trim())); if (b) b.click();
    return !!document.querySelector('.ghosts-split, .sea-stage, .session, .page');
  }, 80);
  // `mode`: the app this person chose. The rest of what is drawn here is the whole app's; null is somebody new.
  const open = async (query, hash, lang = 'en', mode = 'ghostfleet') => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank?${query}` });
    await until(() => document.readyState === 'complete');
    await browser.evaluate((l, m) => { for (const k of Object.keys(localStorage)) if (k !== 'gf.base') localStorage.removeItem(k); localStorage.setItem('gfw.lang', l); if (m) localStorage.setItem('gf.fixture.uimode', m); }, lang, mode);
    await browser.call('Page.navigate', { url: `${srv.base}/?${query}#${hash}` });
    await sleep(300);
    return unlock();
  };

  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    await sleep(300);
    for (const lang of ['en', 'es']) {
      // ── the first open ──
      const menu = async () => { await browser.evaluate((p) => { if (p) document.querySelector('.menu-btn')?.click(); }, width === 390); await sleep(500); };
      const seen = () => browser.evaluate((p) => ({ only: !!document.querySelector('.app.ghosts-only'), app: !!document.querySelector('.app .main'),
        way: document.querySelector(p ? '.side .to-fleet .grow' : '.ghost-roster .to-fleet .grow')?.textContent.trim() ?? null, kept: localStorage.getItem('gf.fixture.uimode') }), width === 390);
      await open('empty=1', '/', lang, null);
      await sleep(1200);
      await shot(`${width}-${lang}-new-install-first-open`);
      // The app is really in this language: the shots named es were once English, because the helper wrote the wrong storage key.
      is(`${width} ${lang}: a new install is drawn in its language`, true, await browser.evaluate((w) => document.body.textContent.includes(w), W[lang]['ghosts.new']));
      await menu();
      const fresh = await seen();
      is(`${width} ${lang}: a new install (no projects) opens on Ghosts, and nothing is kept; nowhere else is offered`, [true, null, null], [fresh.only, fresh.kept, fresh.way]);
      await open('x=1', '/', lang, null);
      await sleep(1200);
      await shot(`${width}-${lang}-demo-first-open`);
      await menu();
      const demo = await seen();
      is(`${width} ${lang}: the demo opens as it does for a new person with projects: on Ghosts, the way to the rest at the foot of the menu, nothing kept`,
         [true, W[lang]['mode.toFleet'], null], [demo.only, demo.way, demo.kept]);
      await shot(`${width}-${lang}-demo-menu`);
      await browser.evaluate((p) => { document.querySelector(p ? '.side .to-fleet' : '.ghost-roster .to-fleet')?.click(); }, width === 390);
      await until(() => !!document.querySelector('.app .main') && !document.querySelector('.app.ghosts-only'));
      const whole = await seen();
      is(`${width} ${lang}: ...one press opens the whole app, and that is kept`, [false, true, 'ghostfleet'], [whole.only, whole.app, whole.kept]);
    }

    // ── an idle ghost: up, nothing to do, waiting for its owner. Not «Inactiva»: that read as broken ──
    for (const lang of ['en', 'es']) {
      const L = W[lang];
      await open('states=1', '/ghosts', lang);
      await until(() => document.querySelectorAll('.ghost-row, .ghost-nav').length >= 3, 80);
      await sleep(600);
      const words = () => browser.evaluate(() => [...document.querySelectorAll('.ghost-st')].map(e => [e.textContent, e.title]));
      const roster = await words();
      is(`${width} ${lang}: the idle ghost reads "${L['ghosts.idle']}" (with its hint), never the fleet's "${L['status.idle']}"`, true,
         roster.some(([w, h]) => w === L['ghosts.idle'] && h === L['ghosts.idle.hint']) && !roster.some(([w]) => w === L['status.idle']));
      is(`${width} ${lang}: ...and the ghost that finished its turn says the same word, so the roster never shows two near-ones`, true,
         roster.some(([w, h]) => w === L['status.ready'] && h === L['status.ready.hint']) && L['ghosts.idle'] === L['status.ready']);
      await shot(`${width}-${lang}-ghosts-roster-states`);
      await open('states=1', '/ghosts/calm-finch', lang);
      await until(() => !!document.querySelector('.ghost-head-line .ghost-st'), 80);
      await sleep(600);
      is(`${width} ${lang}: the chat header of an idle ghost says "${L['ghosts.idle']}"`, [L['ghosts.idle'], L['ghosts.idle.hint']],
         await browser.evaluate(() => { const e = document.querySelector('.ghost-head-line .ghost-st'); return [e?.textContent, e?.title]; }));
      await shot(`${width}-${lang}-ghost-chat-header-idle`);
    }

    // ── the question with four answers (Claude 2.1.354, off a real pane), and one whose answers our words
    // cannot tell apart: no two buttons read the same, whichever language the page is in ──
    const FOUR = ['Yes', "Yes, and don't ask again for npm install and npm test commands in /Users/dev/src/billing-svc", 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'];
    const ALIKE = ['Yes', 'Yes, allow all edits during this session (shift+tab)', 'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session', 'No'];
    for (const lang of ['en', 'es']) for (const [name, four] of [['four', FOUR], ['alike', ALIKE]]) {
      const L = W[lang];
      await open(`extra=${encodeURIComponent(four.join('|'))}`, '/p/acme-api/s/api-fix', lang);
      await until(() => !!document.querySelector('.ask.permission .opt') || !!document.querySelector('button.request-return'), 80);
      await browser.evaluate(() => { const b = document.querySelector('button.request-return'); if (b && !document.querySelector('.ask.permission .opt')) b.click(); });
      await until(() => document.querySelectorAll('.ask.permission .opt').length === 4 && [...document.querySelectorAll('.ask.permission .opt')].every(o => o.getAttribute('aria-disabled') !== 'true'), 80);
      const got = await browser.evaluate(() => [...document.querySelectorAll('.ask.permission .opt')].map(o => { const b = o.querySelector('b'), c = o.querySelector('code'), r = b.getBoundingClientRect(), k = o.getBoundingClientRect(), z = c?.getBoundingClientRect();
        return { n: o.querySelector('.n').textContent, text: b.parentElement.textContent, inside: (!z || z.top >= r.bottom - 1 && z.right <= k.right && z.bottom <= k.bottom && c.scrollWidth <= c.clientWidth + 1) && (r.left >= k.left && r.right <= k.right + 0.5 && b.scrollWidth <= b.clientWidth + 1 || getComputedStyle(b).display === 'inline' && r.right <= k.right + 0.5), seen: k.right <= innerWidth }; }));
      const want = name === 'four' ? [L['sess.opt.yes'], `${L['sess.opt.yesFor']} npm install and npm test`, L['sess.opt.yesAuto'], L['sess.opt.no']] : [L['sess.opt.yes'], ALIKE[1], ALIKE[2], L['sess.opt.no']];
      is(`${width} ${lang}: ${name === 'four' ? 'four answers are four different buttons, and the third says it stops the questions in this chat' : 'two answers our words cannot tell apart are shown as Claude wrote them'}`,
         want.map((x, i) => [String(i + 1), x]), got.map(o => [o.n, o.text]));
      is(`${width} ${lang}: ...each whole inside its button`, true, got.length === 4 && got.every(o => o.inside && o.seen));
      await shot(`${width}-${lang}-permission-${name}`);
    }

    // ── the permission card ──
    for (const [lang, extra] of [['en', null], ['es', null], ['en', 'Maybe later']]) {
      const L = W[lang];
      await open(extra ? `extra=${encodeURIComponent(extra)}` : 'x=1', '/p/acme-api/s/api-fix', lang);
      const card = await until(() => !!document.querySelector('.ask.permission .opt') || !!document.querySelector('button.request-return'), 80);
      // The request card opens as a sheet from the session's "asks" control, or is open already.
      await browser.evaluate(() => { const b = document.querySelector('button.request-return'); if (b && !document.querySelector('.ask.permission .opt')) b.click(); });
      await until(() => !!document.querySelector('.ask.permission .opt'), 60);
      const read = await browser.evaluate(() => ({ opts: [...document.querySelectorAll('.ask.permission .opt')].map(o => ({ n: o.querySelector('.n')?.textContent, text: o.querySelector('b')?.textContent, small: o.querySelector('small')?.textContent || '' })),
        check: document.querySelector('.ask.permission > p.muted')?.textContent || '' }));
      if (!extra) {
        is(`${width} ${lang}: the permission card says "${L['sess.opt.yes']}" / the edits sentence / "${L['sess.opt.no']}", numbered as Claude numbered them`,
           [['1', L['sess.opt.yes']], ['2', L['sess.opt.yesEdits']], ['3', L['sess.opt.no']]], read.opts.slice(0, 3).map(o => [o.n, o.text]));
        is(`${width} ${lang}: ...with no second line of Claude's own words under them`, [], read.opts.filter(o => o.small));
        is(`${width} ${lang}: ...and the check line is plain`, L['sess.checkCmd'], read.check);
        await shot(`${width}-${lang}-permission-sheet`);
        // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
        await until(() => document.querySelectorAll('.ask.permission .opt')[1]?.getAttribute('aria-disabled') !== 'true', 60);
        await browser.evaluate(() => document.querySelectorAll('.ask.permission .opt')[1].click());
        await sleep(300);
        // The demo backend answers in the page and keeps no record of the number, so the number is
        // read where it is drawn (rows above) and where it is sent (plain-words-check.mjs reads
        // session.jsx: onAnswer(String(o.n))). Here: the tap is taken, and the sheet closes on it.
        is(`${width} ${lang}: tapping the second option is taken: its sheet closes`, true, await until(() => !document.querySelector('.ask.permission .opt'), 40));
      } else {
        const last = read.opts[read.opts.length - 1];
        is(`${width}: an option it does not know keeps its own label`, [extra, ''], last ? [last.text, last.small] : null);
      }
    }
  }

  // ── Connect a phone, and the offline banner, against a stand-in daemon ──
  // A daemon that says it trusts this computer (so Settings offers Connect a phone), answers
  // /api/phone-pair with a missing reason, and drops /api/projects on request (the banner).
  let down = false;
  const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  const fx = (n) => JSON.parse(fs.readFileSync(path.join(WEB, 'fixtures', n), 'utf8'));
  const daemon = http.createServer((req, res) => {
    const u = (req.url || '/').split('?')[0];
    const json = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u === '/blank') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>x</title>'); }
    if (u === '/api/health') return json({ ok: true, version: 'x', local_trust: true });
    if (u === '/api/ui-mode') return json({ ok: true, mode: 'ghostfleet', ask: false });
    if (u === '/api/projects') return down ? req.socket.destroy() : json(fx('projects.json'));
    if (u === '/api/phone-pair') return req.method === 'POST' ? json({ ok: true, missing: 'name', text: 'x' }) : json({ ok: true, window: null });
    if (u.startsWith('/api/')) return json({ ok: false, error: 'not here' }, 404);
    const f = path.join(WEB, u === '/' ? 'index.html' : u.replace(/^\/+/, ''));
    fs.readFile(f, (e, buf) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(buf); });
  }).listen(0, '127.0.0.1');
  await new Promise(r => daemon.on('listening', r));
  const dbase = `http://127.0.0.1:${daemon.address().port}`;
  const dopen = async (hash, lang) => {
    await browser.call('Page.navigate', { url: `${dbase}/blank` }); await sleep(300);
    await browser.evaluate((l) => { localStorage.clear(); localStorage.setItem('gfw.lang', l); localStorage.setItem('gf.claudeSignin.offered', '1'); }, lang);
    await browser.call('Page.navigate', { url: `${dbase}/#${hash}` }); await sleep(1800);
  };
  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    await sleep(300);
    for (const lang of ['en', 'es']) {
      const L = W[lang], tag = `${width} ${lang}`;
      down = false;
      await dopen('/settings', lang);
      await browser.evaluate((w) => [...document.querySelectorAll('button')].find(x => x.textContent.trim() === w)?.click(), L['pair.title']);
      await until(() => !!document.querySelector('.pair-missing'), 60);
      const before = await browser.evaluate(() => { const m = document.querySelector('.pair-missing'); const r = m.getBoundingClientRect(); return { text: m.textContent, top: Math.round(r.top), btn: [...document.querySelectorAll('.modal button')].map(b => b.textContent.trim()), body: document.querySelector('.modal')?.textContent || '' }; });
      is(`${tag}: Connect a phone, with no name for the computer, says it in a sentence`, L['pair.missing.name'], before.text);
      is(`${tag}: ...with no command in the sheet, only the way to the steps`, [false, true], [/fleet-serve|tailscale serve|--rp-id/.test(before.body), before.btn.includes(L['pair.fixHow'])]);
      await shot(`${width}-${lang}-connect-a-phone-missing`);
      await browser.evaluate((w) => [...document.querySelectorAll('.modal button')].find(x => x.textContent.trim() === w)?.click(), L['pair.fixHow']);
      await sleep(500);
      // The first dialog is not drawn while the second is: two boxes at a desk, one edge sticking out around the other, read as a glitch.
      const after = await browser.evaluate(() => {
        const vis = (n) => !!n && getComputedStyle(n).visibility !== 'hidden';
        const boxes = [...document.querySelectorAll('.modal.sheet')];
        const cmd = document.querySelector('.pair-cmd'), sentence = document.querySelector('.pair-fix');
        return { sheets: boxes.length, drawn: boxes.filter(vis).length, top: Math.round(document.querySelector('.pair-missing')?.getBoundingClientRect().top ?? -1),
          fix: cmd?.textContent || '', title: [...document.querySelectorAll('.modal h2')].filter(vis).map(h => h.textContent),
          own: !!cmd && !!sentence && !sentence.contains(cmd) && cmd.getBoundingClientRect().top >= sentence.getBoundingClientRect().bottom - 1,
          mono: cmd ? getComputedStyle(cmd).fontFamily : '' };
      });
      is(`${tag}: "${L['pair.fixHow']}" opens a sheet that has the command`, [true, [L['pair.fix.title']]], [/fleet-serve init/.test(after.fix), after.title]);
      is(`${tag}: ...the first dialog is not drawn under it (one dialog to read), and its text did not move`, [2, 1, before.top], [after.sheets, after.drawn, after.top]);
      is(`${tag}: ...the command is on its own line, in the command style, and not in the sentence`, [true, true], [after.own, /mono|menlo|courier/i.test(after.mono)]);
      await shot(`${width}-${lang}-connect-a-phone-fix-sheet`);
      // The way back: closing the second brings the first back whole.
      await browser.evaluate(() => [...document.querySelectorAll('.modal h2')].filter(h => getComputedStyle(h.closest('.modal')).visibility !== 'hidden').map(h => h.closest('.modal').querySelector('.x'))[0]?.click());
      await sleep(500);
      is(`${tag}: ...and closing it gives the first one back`, [1, 1], await browser.evaluate(() => [document.querySelectorAll('.modal.sheet').length, [...document.querySelectorAll('.modal.sheet')].filter(n => getComputedStyle(n).visibility !== 'hidden').length]));
      // The banner.
      await dopen('/', lang);
      down = true;
      // A read every 5 s, and the bar 6 s after the first that gets no answer.
      const banner = await until(() => !!document.querySelector('.demo-bar.off'), 200);
      const bar = await browser.evaluate(() => document.querySelector('.demo-bar.off')?.textContent || '');
      is(`${tag}: the computer going quiet is said as your computer, not the server`, [true, false], [banner && bar.startsWith(L['phone.offlineNever']), /server|servidor/i.test(bar)]);
      await shot(`${width}-${lang}-offline-banner`);
      down = false;
    }
  }
  daemon.close();
} finally {
  try { await browser?.close(); } catch {}
  srv.close();
}
process.stdout.write(rows.join('\n') + '\n');
