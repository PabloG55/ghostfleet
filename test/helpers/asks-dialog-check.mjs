// THE PERMISSION DIALOG'S CARDS, DRAWN FROM THE DEMO DATA (web/fixtures/asks.json), in a headless
// Chrome at 390x844 (a phone: a bottom sheet) and 1280x800 (a desk: a centred modal). Each card in
// it is the chat's own PromptCard, whose refusal line (.ask-said) keeps two empty lines in the chat
// so a line appearing there moves no answer under the finger. In the dialog that empty pair was a
// 56px hole between the last answer and "This runs on your computer", on every card. What it holds:
//   - in the dialog, the note sits right under the last answer, on every card;
//   - an answer the fixture refuses is still said in the dialog's card, under the answers;
//   - the chat's own card (a session's dialog, the bypass consent) still keeps its two lines empty.
//   - a request answered is off the list as THAT request: the same command asked for again is shown;
//   - only a refusal the server wrote says the answer did not reach Claude.
// Prints one row per line, name \x1f want \x1f got. argv[2]: the web dir; argv[3]: where to put the
// screenshots (dialog-<width>.png), if anywhere.
import './isolated.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import EN from '../../web/ui/words/en.js';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const WEB = path.resolve(process.argv[2] || path.join(ROOT, 'web'));
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const rows = [];
const is = (name, want, got) => rows.push([name, String(want), String(got)].join('\x1f'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const srv = await serveDir(WEB);

// A COMPUTER OF OUR OWN, for what the demo data cannot be: the same request asked twice, and an answer lost on the
// way. `st.asks` is what it lists and `st.verb` what it does with an answer. It trusts this machine, so no passkey.
const st = { asks: [], verb: null };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const own = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const json = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (p === '/api/verb') { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => (st.verb || (() => json(200, { ok: true, text: 'answered' })))({ json, res, req, body })); return; }
  if (p === '/api/ui-mode') return json(200, { ok: true, mode: 'ghostfleet', chosen: true });   // the line is Home's
  if (p === '/api/asks') return json(200, { ok: true, asks: st.asks });
  if (p === '/api/projects') return json(200, { ok: true, projects: [{ name: 'acme-api', sessions: [] }], local_trust: true });
  if (p.startsWith('/api/')) return json(200, { ok: true, local_trust: true });
  const file = path.join(WEB, p === '/' ? 'index.html' : p);
  fs.readFile(file, (e, data) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(data); });
});
await new Promise(r => own.listen(0, '127.0.0.1', r));
const ownBase = `http://127.0.0.1:${own.address().port}`;
const request = (since) => ({ project: 'acme-api', sock: 'cf-acme', session: 'api-fix', since, line: '',
  prompt: { kind: 'permission', tool: 'Bash command', command: 'npm test', fingerprint: 'f-same', options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }] } });
let b = null;
try {
  for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) {
    b = await wholeApp(launch({ width: w, height: h, scale: 2, mobile }));
    const errors = [];
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '').split('\n')[0]); });
    const until = async (fn, ...a) => { for (let i = 0; i < 150; i++) { const v = await b.evaluate(fn, ...a).catch(() => null); if (v) return v; await sleep(100); } return null; };
    const still = () => b.evaluate(() => Promise.all(document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true));
    // A clean page each time, in English, past the lock; `refusal` makes the fixture refuse answers.
    const load = async (refusal = '') => {
      await b.call('Page.navigate', { url: srv.base + '/' });
      await until(() => document.readyState === 'complete');
      await b.evaluate((n) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en');
        if (n) localStorage.setItem('gf.fixture.answerRefusal', n); return true; }, refusal);
      await b.call('Page.navigate', { url: srv.base + '/' });
      const lock = esc(en['lock.bypass']);
      await until((r) => [...document.querySelectorAll('.auth-card button')].some(e => new RegExp(r, 'i').test(e.textContent)), lock);
      await b.evaluate((r) => { [...document.querySelectorAll('.auth-card button')].find(e => new RegExp(r, 'i').test(e.textContent))?.click(); return true; }, lock);
      await until(() => !!document.querySelector('.app'));
    };
    // The sea's folded line, tapped: resolves once the dialog shows its cards and is still.
    const openAsks = async () => {
      if (!await until(() => !!document.querySelector('.asks-fold'))) return false;
      await b.evaluate(() => { document.querySelector('.asks-fold').click(); return true; });
      const ok = !!await until(() => !!document.querySelector('[role=dialog] .asks-item .ask.permission .opt'));
      if (ok) await still();
      return ok;
    };
    const cards = () => b.evaluate(() => [...document.querySelectorAll('[role=dialog] .asks-item .ask.permission')].map(a => {
      const last = [...a.querySelectorAll('.ask-opts .opt')].at(-1), note = a.querySelector(':scope > p.muted.small'), said = a.querySelector('.ask-said');
      return { gap: last && note ? Math.round(note.getBoundingClientRect().top - last.getBoundingClientRect().bottom) : null,
               said: said ? said.textContent.trim() : null, saidH: said ? Math.round(said.getBoundingClientRect().height) : null };
    }));

    await load();
    const opened = await openAsks();
    is(`${w}: the folded line opens the permission dialog`, true, opened);
    // The first of the demo data's two is a command, and Claude calls it "Bash command".
    is(`${w}: ...and says of the first what will happen, not what the tool is called`, `api-fix: ${en['sess.title.command']}`, await b.evaluate(() => document.querySelector('.asks-first')?.textContent.trim() || 'no line'));
    if (opened) {
      const c = await cards();
      // The flex gap between them is 10px; the empty pair of lines made it 56.
      is(`${w}: in the dialog, the note sits right under the last answer on every card`, 'yes',
         c.length >= 1 && c.every(x => x.gap !== null && x.gap <= 12) ? 'yes' : `no: ${c.map(x => x.gap + 'px').join(', ') || 'no cards'}`);
      if (shots) { await sleep(300); const { data } = await b.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `dialog-${w}.png`), Buffer.from(data, 'base64')); }
    }

    // A refused answer, in the dialog: the line is still there to say so.
    await load('other');
    if (await openAsks()) {
      // One that has just come up takes no answer yet (web/ui/ui.jsx useStill).
      await until(() => document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.getAttribute('aria-disabled') !== 'true');
      await b.evaluate(() => { document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.click(); return true; });
      const said = await until(() => { const s = document.querySelector('[role=dialog] .asks-item .ask-said'); const t = s?.textContent.trim();
        return t ? { t, h: Math.round(s.getBoundingClientRect().height) } : null; });
      is(`${w}: a refused answer in the dialog is said in its card, under the answers`, 'yes',
         said && said.h > 0 ? 'yes' : `no: ${said ? `a ${said.h}px line` : 'no line'}`);
    } else is(`${w}: a refused answer in the dialog is said in its card, under the answers`, 'yes', 'no: the dialog did not open');
    // One that may have been taken is not said as one that did not arrive, which asks for a second tap: that
    // tap could answer the next question.
    await load('unknown');
    const unsure = await openAsks() && await until(() => document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.getAttribute('aria-disabled') !== 'true')
      && await b.evaluate(() => { document.querySelector('[role=dialog] .asks-item .ask.permission .opt')?.click(); return true; })
      && await until(() => document.querySelector('[role=dialog] .asks-item .ask-said')?.textContent.trim() || null);
    is(`${w}: ...and one that nobody can say was taken is said as that`, EN['sess.answerUnknown'], unsure || 'no line');

    // The chat's own card keeps its two lines: the bypass consent a starting worker is stopped on.
    await load();
    await b.evaluate(() => { location.hash = '#/p/acme-api/s/rate-limit'; return true; });
    const kept = await until(() => { const s = document.querySelector('[role=dialog] .ask .ask-said');
      return s && !s.closest('.asks-item') ? { t: s.textContent.trim(), h: Math.round(s.getBoundingClientRect().height) } : null; });
    is(`${w}: the chat's own card still keeps its refusal line's room, empty`, 'yes',
       kept && kept.t === '' && kept.h >= 30 ? 'yes' : `no: ${kept ? `${kept.h}px, "${kept.t}"` : 'no card'}`);

    is(`${w}: no page error`, '', errors.join(' | '));

    // ── against the computer above ──
    const openOwn = async () => {
      await b.call('Page.navigate', { url: 'about:blank' });
      await b.call('Page.navigate', { url: ownBase + '/' });
      await until(() => document.readyState === 'complete');
      await b.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gfw.lang', 'en'); return true; });
      await b.call('Page.navigate', { url: 'about:blank' });
      await b.call('Page.navigate', { url: ownBase + '/' });
      return openAsks();
    };
    const tapYes = async () => {
      await until(() => document.querySelector('[role=dialog] .asks-item .opt')?.getAttribute('aria-disabled') !== 'true');
      await sleep(150);
      return b.evaluate(() => { document.querySelector('[role=dialog] .asks-item .opt')?.click(); return true; });
    };
    const listed = () => b.evaluate(() => !!document.querySelector('.asks-fold'));
    const READ = 5200; // past the card's next read of the list (4 s)

    st.asks = [request(1000)]; st.verb = null;
    const up = await openOwn();
    is(`${w}: a request from the computer is listed`, true, up);
    if (up) {
      await tapYes();
      await until(() => !document.querySelector('.asks-fold'));
      await sleep(READ);
      is(`${w}: answered, it stays off the list while the computer still lists that one`, false, await listed());
      st.asks = [request(2000)];
      await sleep(READ);
      is(`${w}: the same command asked for again is listed, line and card`, true, await listed());
      // The computer may miss the gap between the two, and then only the time tells them apart.
      await openOwn(); await tapYes();
      await until(() => !document.querySelector('.asks-fold'));
      await b.evaluate(() => { const real = Date.now; Date.now = () => real() + 30000; return true; });
      await sleep(READ);
      is(`${w}: ...and after 25 s it is listed even when the computer saw no gap`, true, await listed());
    }

    // The dialog goes with its last request, and only a push opens it by itself.
    const sheet = () => b.evaluate(() => [!!document.querySelector('[role=dialog] .asks-item'), !!document.querySelector('.asks-fold')].join());
    st.asks = [request(1000)]; st.verb = null;
    if (await openOwn()) {
      await tapYes();
      await until(() => !document.querySelector('.asks-fold'));
      st.asks = [{ ...request(3000), session: 'docs-pass' }];
      await until(() => !!document.querySelector('.asks-fold'));
      await sleep(500);
      is(`${w}: after the last one was answered, the next request brings the line and no dialog`, 'false,true', await sheet());
    }
    // The tap on a push: the app is opened for it, and the list may arrive after that.
    const push = async () => {
      await b.call('Page.navigate', { url: 'about:blank' });
      await b.call('Page.navigate', { url: ownBase + '/#asks' });
      await until(() => !!document.querySelector('.app'));
    };
    st.asks = [];
    await push(); await sleep(1500);
    st.asks = [request(4000)];
    is(`${w}: opened for a push, the dialog opens by itself when the list arrives`, true, !!await until(() => !!document.querySelector('[role=dialog] .asks-item')));
    st.asks = [];
    await push(); await sleep(17000);
    st.asks = [request(5000)];
    await until(() => !!document.querySelector('.asks-fold'));
    await sleep(500);
    is(`${w}: ...and a push for a request already gone does not open it for a later one`, 'false,true', await sheet());

    const LOST = [
      ['a line that died', ({ req }) => req.socket.destroy(), 'sess.answerUnknown'],
      ['a page from something in between', ({ res }) => { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<h1>Bad gateway</h1>'); }, 'sess.answerUnknown'],
      ['a sign-in page from a network in between', ({ res }) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>Sign in to the network</h1>'); }, 'sess.answerUnknown'],
      ['another service’s JSON', ({ json }) => json(404, { error: 'not found' }), 'sess.answerUnknown'],
      ['a time limit on the computer', ({ json }) => json(504, { ok: false, text: 'timed out' }), 'sess.answerUnknown'],
      ['the computer’s own refusal', ({ json }) => json(400, { ok: false, text: 'fleet-answer: no pane' }), 'sess.answerRefused'],
    ];
    for (const [what, verb, key] of w === 390 ? LOST : LOST.slice(0, 1)) {
      st.asks = [request(1000)]; st.verb = verb;
      const said = await openOwn() && await tapYes()
        && await until(() => document.querySelector('[role=dialog] .asks-item .ask-said')?.textContent.trim() || null);
      is(`${w}: ${what}: the card says what is known`, EN[key], said || 'no line');
    }
    await b.close(); b = null;
  }
} finally {
  if (b) await b.close().catch(() => {});
  srv.close?.();
  own.closeAllConnections?.(); own.close();
}
process.stdout.write(rows.join('\n') + '\n');
