#!/usr/bin/env node
// bypass-worker-check — a check that goes round the service worker really does (lib/browser.mjs bypassWorker).
//
//     node test/helpers/bypass-worker-check.mjs        # "name <US> want <US> got" rows
//
// A page, a file it asks for and a service worker that answers for both, each saying who answered. The
// fault is the helper's own call sent without the one before it, through a target that drops only
// that: Chrome answers it with no error and the worker goes on answering. It needs a real browser,
// since which calls Chrome takes and does nothing with is the whole question.
//   EVERY REQUEST ASKS WHO CONTROLS THE PAGE TOO. A page with no worker is answered by the server
// whatever the bypass does, so "server" alone would be green on a fixture that never registered one.
import http from 'node:http';
import { launch, bypassWorker } from '../../lib/browser.mjs';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const page = (who) => `<!doctype html><title>${who}</title><p>${who}</p>`;
const SW = `
  addEventListener('install', () => skipWaiting());
  addEventListener('activate', (e) => e.waitUntil(clients.claim()));
  addEventListener('fetch', (e) => e.respondWith(e.request.mode === 'navigate'
    ? new Response(${JSON.stringify(page('worker'))}, { headers: { 'content-type': 'text/html' } })
    : new Response('worker')));`;
const srv = http.createServer((req, res) => {
  const [type, body] = req.url === '/sw.js' ? ['text/javascript', SW] : req.url === '/who' ? ['text/plain', 'server'] : ['text/html', page('server')];
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;

let b = null, code = 0;
try {
  b = await launch({ width: 400, height: 300 });
  const load = async (t) => {
    const { loaderId } = await t.call('Page.navigate', { url });
    for (let i = 0; i < 200; i++) {
      const { frameTree } = await t.call('Page.getFrameTree');
      if (frameTree.frame.loaderId === loaderId && await t.evaluate(() => document.readyState === 'complete').catch(() => false)) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the page never loaded');
  };
  // Who answers a request this page makes, and whether a worker controls the page that made it.
  const asked = (t) => t.evaluate(async () => `${await (await fetch('/who')).text()}, ${navigator.serviceWorker.controller ? 'controlled' : 'no worker'}`);
  const drawn = async (t) => { await load(t); return t.evaluate(() => document.title); };

  await load(b);
  await b.evaluate(async () => {
    const taken = new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    await navigator.serviceWorker.register('/sw.js');
    if (!navigator.serviceWorker.controller) await taken;
  });

  // A tab of its own for each, so that neither has a domain the other turned on.
  const raw = await b.newTab();
  is('with nothing asked for, the worker answers for the page', 'worker', await drawn(raw));
  is('...and for what the page asks for', 'worker, controlled', await asked(raw));
  const said = await bypassWorker({ call: (m, p) => (m === 'Network.enable' ? {} : raw.call(m, p)) }).then(() => 'no error', (e) => String(e.message));
  is('the bypass with the Network domain off is taken with no error', 'no error', said);
  is('...and the worker still answers', 'worker, controlled', await asked(raw));
  is('...for the next page too', 'worker', await drawn(raw));

  const tab = await b.newTab();
  is('another tab begins behind the worker', 'worker', await drawn(tab));
  await bypassWorker(tab);
  is('with bypassWorker the server answers, while the worker controls the page', 'server, controlled', await asked(tab));
  is('...and the next page is the server\'s', 'server', await drawn(tab));
  await bypassWorker(tab, false);
  is('bypassWorker(tab, false) puts the worker back', 'worker', await drawn(tab));
  is('...for what the page asks for too', 'worker, controlled', await asked(tab));
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) rows.push(`#SKIP${US}going round the service worker${US}no chrome`);
  else { console.error(String((e && e.stack) || e)); code = 1; }
} finally {
  if (b) await b.close();
  srv.closeAllConnections?.(); srv.close();
}
console.log(rows.join('\n'));
process.exit(code);
