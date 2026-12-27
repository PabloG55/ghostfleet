#!/usr/bin/env node
// test/helpers/past-worker-check.mjs: lib/browser.mjs bypassServiceWorker() goes around a service worker
// that is really there, and the bypass on its own does not.
//
//     node test/helpers/past-worker-check.mjs          # "name <US> want <US> got" rows
//
// Two files whose bytes say who answered: the server's say "the server", and the worker answers the same
// addresses with "the worker". So a row cannot pass because both would have given the same page, which is
// how the checks that made only the second call stayed green: the app's worker serves the app's own files.
//   Each row is a tab of its own, since both settings belong to one target. The bypass on its own is the
// helper itself with Network.enable kept from Chrome, so what is shown to do nothing is exactly the call
// the helper makes, and the raw method is written in no check, this one included.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, serveDir, sleep, bypassServiceWorker } from '../../lib/browser.mjs';

const US = '\x1f', rows = [];
const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join(US));
const flush = () => process.stdout.write(rows.join('\n') + '\n');

const web = fs.mkdtempSync(path.join(os.tmpdir(), 'past-worker.'));
process.on('exit', () => fs.rmSync(web, { recursive: true, force: true }));
fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>x</title><p>the server</p>');
fs.writeFileSync(path.join(web, 'answer.html'), 'the server');
fs.writeFileSync(path.join(web, 'sw.js'), `
  addEventListener('install', () => skipWaiting());
  addEventListener('activate', (e) => e.waitUntil(clients.claim()));
  addEventListener('fetch', (e) => e.respondWith(new Response('<!doctype html><title>x</title><p>the worker</p>', { headers: { 'content-type': 'text/html' } })));
`);
const srv = await serveDir(web);
let b;
try { b = await launch({ width: 400, height: 300, scale: 1 }); }
catch (e) {
  srv.close();
  if (!/no chrome/i.test(String(e && e.message))) throw e;
  rows.push(['#SKIP', 'around the service worker', 'no chrome'].join(US)); flush(); process.exit(0);
}
try {
  const until = async (t, fn) => { for (let i = 0; i < 200; i++) { const v = await t.evaluate(fn).catch(() => null); if (v) return v; await sleep(50); } return null; };
  // A load is over when a document with a new mark in its address has drawn its line.
  let n = 0;
  const load = async (t) => {
    const mark = `?load=${++n}`;
    await t.call('Page.navigate', { url: `${srv.base}/${mark}` });
    for (let i = 0; i < 200; i++) {
      const v = await t.evaluate((m) => location.search === m && document.readyState === 'complete' && document.querySelector('p')?.textContent, mark).catch(() => null);
      if (v) return v;
      await sleep(50);
    }
    return 'no page';
  };
  const controlled = (t) => until(t, () => !!navigator.serviceWorker.controller);
  // Who answers a request the open page makes, and whether a worker controls that page as it asks.
  const ask = (t) => t.evaluate(async () => {
    const said = /the (server|worker)/.exec(await (await fetch('answer.html', { cache: 'no-store' })).text());
    return [navigator.serviceWorker.controller ? 'controlled' : 'no worker', said && said[0]];
  });

  // The worker in, by a tab nothing was asked of.
  is('the first page, before there is a worker, is the server\'s', 'the server', await load(b));
  await b.evaluate(async () => { await navigator.serviceWorker.register('sw.js'); });
  is('the worker controls the page', true, await controlled(b));
  is('...and answers for it, or the rows below show nothing', ['controlled', 'the worker'], await ask(b));

  // The bypass on its own: accepted, and without effect.
  const raw = await b.newTab(), replies = [];
  is('a new tab\'s page comes from the worker', 'the worker', await load(raw));
  await controlled(raw);
  await bypassServiceWorker({ call: async (m, p) => {
    if (m === 'Network.enable') return {};
    const r = await raw.call(m, p); replies.push(r); return r;
  } });
  is('the bypass alone, with the Network domain off, is taken without an error', [{}], replies);
  is('...and the page\'s request is still answered by the worker', ['controlled', 'the worker'], await ask(raw));
  is('...and so is the next page', 'the worker', await load(raw));

  // The helper.
  const past = await b.newTab();
  is('another tab\'s page comes from the worker', 'the worker', await load(past));
  await controlled(past);
  await bypassServiceWorker(past);
  is('with the helper the same page\'s request is answered by the server, the worker still in control', ['controlled', 'the server'], await ask(past));
  is('...and the next page is the server\'s', 'the server', await load(past));
  is('...while a tab that did not ask still has the worker', ['controlled', 'the worker'], await ask(b));
  await bypassServiceWorker(past, false);
  is('turned off again, the next page is the worker\'s', 'the worker', await load(past));
} finally { flush(); await b.close(); srv.close(); }
