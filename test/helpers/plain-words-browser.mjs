// PLAIN WORDS, drawn (web/ui/app.jsx, mode.jsx, session.jsx, phonepair.jsx): the demo backend in a
// headless Chrome at a phone's width and a computer's. What it holds:
//   - a fleet with no projects opens on Ghosts, with no chooser, and keeps that as its choice;
//   - a fleet with projects is asked, as before;
//   - a permission card draws each recognised option as its plain sentence (no key hint, no
//     "accept edits"), an option it does not know under its own label, and a tap sends the option's
//     own number whatever the label says;
//   - Connect a phone's missing reason is a sentence with no command in it, and "How to fix it on
//     the computer" opens a sheet that has the command.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put
// the screenshots, if anywhere.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';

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
  await browser.call('Network.enable'); await browser.call('Network.setBypassServiceWorker', { bypass: true });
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
      if (u.includes('/fixtures/ui-mode.json') && q.get('asked') === '1') return json({ mode: null, ask: true });
      if (u.includes('/fixtures/projects.json') && q.get('empty') === '1')
        return real(url, opts).then(r => r.json()).then(j => new Response(JSON.stringify({ ...j, projects: [] }), { status: 200 }));
      if (u.includes('/fixtures/pane-acme-api-api-fix.json') && q.get('extra'))
        return real(url, opts).then(r => r.json()).then(j => {
          j.prompt.options = [...j.prompt.options, { n: j.prompt.options.length + 1, label: q.get('extra') }];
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
    const b = [...document.querySelectorAll('button')].find(b => /continue without/i.test(b.textContent)); if (b) b.click();
    return !!document.querySelector('.ghosts-split, .mode-pick, .sea-stage, .session, .page');
  }, 80);
  const open = async (query, hash, lang = 'en') => {
    await browser.call('Page.navigate', { url: `${srv.base}/blank?${query}` });
    await until(() => document.readyState === 'complete');
    await browser.evaluate((l) => { for (const k of Object.keys(localStorage)) if (k !== 'gf.base') localStorage.removeItem(k); localStorage.setItem('gf.lang', l); }, lang);
    await browser.call('Page.navigate', { url: `${srv.base}/?${query}#${hash}` });
    await sleep(300);
    return unlock();
  };

  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    await sleep(300);
    for (const lang of ['en', 'es']) {
      // ── the first open ──
      await open('asked=1&empty=1', '/', lang);
      await sleep(1200);
      const fresh = await browser.evaluate(() => ({ chooser: !!document.querySelector('.mode-pick'), ghosts: !!document.querySelector('.ghosts-split, .ghosts-only'),
        only: !!document.querySelector('.ghosts-only'), kept: localStorage.getItem('gf.fixture.uimode') }));
      is(`${width} ${lang}: a new install (no projects) opens on Ghosts, with no chooser`, [false, 'ghosts'], [fresh.chooser, fresh.kept]);
      await shot(`${width}-${lang}-new-install-first-open`);
      await open('asked=1', '/', lang);
      await sleep(1200);
      const old = await browser.evaluate(() => ({ chooser: !!document.querySelector('.mode-pick'), title: document.querySelector('.mode-pick h1')?.textContent || '',
        opts: [...document.querySelectorAll('.mode-opt b')].map(b => b.textContent), kept: localStorage.getItem('gf.fixture.uimode') }));
      is(`${width} ${lang}: a fleet with projects is still asked`, [true, null], [old.chooser, old.kept]);
      if (lang === 'en') is(`${width}: ...and the two apps carry the plain names`, [en['mode.ghostfleet'], en['mode.ghosts']], old.opts);
      await shot(`${width}-${lang}-fleet-with-projects-chooser`);
    }

    // ── the permission card ──
    for (const extra of [null, 'Maybe later']) {
      await open(extra ? `extra=${encodeURIComponent(extra)}` : 'x=1', '/p/acme-api/s/api-fix');
      const card = await until(() => !!document.querySelector('.ask.permission .opt') || !![...document.querySelectorAll('button')].find(b => /permission|asks/i.test(b.textContent)), 80);
      // The request card opens as a sheet from the session's "asks" control, or is open already.
      await browser.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => /asks|permission/i.test(b.textContent) && !b.closest('.ask')); if (b && !document.querySelector('.ask.permission .opt')) b.click(); });
      await until(() => !!document.querySelector('.ask.permission .opt'), 60);
      const read = await browser.evaluate(() => ({ opts: [...document.querySelectorAll('.ask.permission .opt')].map(o => ({ n: o.querySelector('.n')?.textContent, text: o.querySelector('b')?.textContent, small: o.querySelector('small')?.textContent || '' })),
        check: document.querySelector('.ask.permission > p.muted')?.textContent || '' }));
      if (!extra) {
        is(`${width}: the permission card says "${en['sess.opt.yes']}" / the edits sentence / "${en['sess.opt.no']}", numbered as Claude numbered them`,
           [['1', en['sess.opt.yes']], ['2', en['sess.opt.yesEdits']], ['3', en['sess.opt.no']]], read.opts.slice(0, 3).map(o => [o.n, o.text]));
        is(`${width}: ...with no second line of Claude's own words under them`, [], read.opts.filter(o => o.small));
        is(`${width}: ...and the check line is plain`, en['sess.checkCmd'], read.check);
        await shot(`${width}-permission-sheet`);
        await browser.evaluate(() => document.querySelectorAll('.ask.permission .opt')[1].click());
        await sleep(300);
        // The demo backend answers in the page and keeps no record of the number, so the number is
        // read where it is drawn (rows above) and where it is sent (plain-words-check.mjs reads
        // session.jsx: onAnswer(String(o.n))). Here: the tap is taken, and the sheet closes on it.
        is(`${width}: tapping the second option is taken: its sheet closes`, true, await until(() => !document.querySelector('.ask.permission .opt'), 40));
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
    down = false;
    await dopen('/settings', 'en');
    await browser.evaluate(() => [...document.querySelectorAll('button')].find(x => /connect a phone/i.test(x.textContent))?.click());
    await until(() => !!document.querySelector('.pair-missing'), 60);
    const before = await browser.evaluate(() => { const m = document.querySelector('.pair-missing'); const r = m.getBoundingClientRect(); return { text: m.textContent, top: Math.round(r.top), btn: [...document.querySelectorAll('.modal button')].map(b => b.textContent.trim()), body: document.querySelector('.modal')?.textContent || '' }; });
    is(`${width}: Connect a phone, with no name for the computer, says it in a sentence`, en['pair.missing.name'], before.text);
    is(`${width}: ...with no command in the sheet, only the way to the steps`, [false, true], [/fleet-serve|tailscale serve|--rp-id/.test(before.body), before.btn.includes(en['pair.fixHow'])]);
    await shot(`${width}-connect-a-phone-missing`);
    await browser.evaluate((w) => [...document.querySelectorAll('.modal button')].find(x => x.textContent.trim() === w)?.click(), en['pair.fixHow']);
    await sleep(500);
    const after = await browser.evaluate(() => ({ sheets: document.querySelectorAll('.modal.sheet').length, top: Math.round(document.querySelector('.pair-missing')?.getBoundingClientRect().top ?? -1),
      fix: document.querySelector('.pair-cmd')?.textContent || '', title: [...document.querySelectorAll('.modal h2')].map(h => h.textContent) }));
    is(`${width}: "How to fix it on the computer" opens a sheet that has the command`, [true, en['pair.fix.title']], [/fleet-serve init/.test(after.fix), after.title[after.title.length - 1]]);
    is(`${width}: ...a sheet over the first, which does not move`, [2, before.top], [after.sheets, after.top]);
    await shot(`${width}-connect-a-phone-fix-sheet`);
    // The banner.
    await dopen('/', 'en');
    down = true;
    const banner = await until(() => !!document.querySelector('.demo-bar.off'), 120);
    const bar = await browser.evaluate(() => document.querySelector('.demo-bar.off')?.textContent || '');
    is(`${width}: the computer going quiet is said as your computer, not the server`, [true, false], [banner && bar.startsWith(en['phone.offlineNever']), /server/i.test(bar)]);
    await shot(`${width}-offline-banner`);
    down = false;
  }
  daemon.close();
} finally {
  try { await browser?.close(); } catch {}
  srv.close();
}
process.stdout.write(rows.join('\n') + '\n');
