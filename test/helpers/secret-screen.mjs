// A throwaway demo daemon: exercise the actual shared modal, phone sheet and Settings.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { launch, sleep, findChrome } from '../../lib/browser.mjs';

const labels = ['desktop raises a masked modal with session, name and why', 'phone raises a bottom sheet without moving the screen', 'browser Save reaches the waiter without chat or storage', 'Settings deletes a saved name', 'desktop help and footer have no empty feedback spacer', 'a failed list says it could not load and will retry, never pending, and the next good poll clears it', 'neither a failed list nor a failed Delete moves a saved row', 'a failed Delete says the secret could not be deleted, never pending'];
const results = new Map(labels.map(l => [l, false]));
// lib/browser.mjs writes this row itself when a process that launched a browser exits. With no
// browser nothing writes it, so it is skipped here by the same name and the row count holds.
const cspLabel = 'the run had no Content-Security-Policy violation';
if (!findChrome()) { for (const l of [...labels, cspLabel]) console.log(`#SKIP\x1f${l}\x1fno chrome on this machine`); process.exit(0); }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-secret-screen-'));
const fleet = path.join(dir, '.claude-personal/fleet'); fs.mkdirSync(fleet, { recursive: true });
// This owner already chose the whole app (web/ui/mode.jsx). A home with no choice opens on the
// chooser after the unlock, and a page asked for by address waits behind it: "Settings did not open".
fs.mkdirSync(path.join(dir, '.config/ghostfleet'), { recursive: true });
fs.writeFileSync(path.join(dir, '.config/ghostfleet/ui-mode'), 'ghostfleet\n');
const env = { ...process.env, HOME: dir, CLAUDE_FLEET_DIR: fleet, CLAUDE_CONFIG_DIR: path.dirname(fleet),
  GHOSTFLEET_SECRET_FILE_KEY: '1', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_SLOT: 'billing-svc', CLAUDE_FLEET_SOCK: 'acme-api',
  GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(fleet, 'audit.jsonl') };
delete env.CLAUDE_FLEET_SESSION;
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt >= 0 ? path.resolve(process.argv[shotsAt + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const snapAt = process.argv.indexOf('--snapshots');
const snapshots = snapAt >= 0 ? path.resolve(process.argv[snapAt + 1]) : null;
if (snapshots) fs.mkdirSync(snapshots, { recursive: true });
let server, browser; const waiters = new Set(); const errors = [];
async function until(fn) { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } return false; }
try {
  const reservation = net.createServer(); await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const base = `http://localhost:${port}`;
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base] }));
  const log = fs.openSync(path.join(fleet, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { return false; } });
  browser = await launch({ width: 1280, height: 900, scale: 1 });
  browser.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails?.text || 'page error'); });
  await browser.call('Page.navigate', { url: `${base}/#/settings` });
  if (!await until(() => browser.evaluate(() => document.querySelector('.page-head h1')?.textContent === 'Settings'))) throw new Error('Settings did not open');
  function ask(name = 'ACME_API_KEY', why = 'Access acme-api') {
    const child = spawn(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), 'request', name, why, '--timeout', '60'], { env });
    waiters.add(child); let out = '';
    child.stdout.on('data', b => { out += b; }); child.stderr.resume();
    return new Promise(r => child.once('close', code => { waiters.delete(child); r({ code, out }); }));
  }
  let last;
  async function capture(name) {
    if (shots && /^(1280|390)-secret-request$/.test(name)) {
      const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    }
    if (snapshots) {
      const html = await browser.evaluate(async () => {
        const copy = document.documentElement.cloneNode(true);
        copy.querySelectorAll('script').forEach(n => n.remove());
        // Audit the changed component, keeping its real rendered DOM, fonts and locked skin.
        // The separate PNG above still shows the whole real app and its unchanged backdrop.
        const surface = copy.querySelector('.secret-request') || copy.querySelector('.scrim.sheet-scrim');
        copy.querySelector('.app').replaceChildren(surface);
        if (innerWidth <= 900) copy.style.setProperty('--safe-b', '34px');
        for (const link of copy.querySelectorAll('link[rel=stylesheet]')) {
          const url = new URL(link.getAttribute('href'), location.href);
          let css = await (await fetch(url)).text();
          for (const match of [...css.matchAll(/url\(([^)]+)\)/g)]) {
            const asset = new URL(match[1].replace(/['"]/g, ''), url);
            if (asset.protocol === 'data:') continue;
            const blob = await (await fetch(asset)).blob();
            const data = await new Promise(r => { const reader = new FileReader(); reader.onload = () => r(reader.result); reader.readAsDataURL(blob); });
            css = css.replace(match[0], `url("${data}")`);
          }
          const style = document.createElement('style'); style.textContent = css; link.replaceWith(style);
        }
        copy.querySelectorAll('link:not([rel=stylesheet])').forEach(n => n.remove());
        return '<!doctype html>' + copy.outerHTML;
      });
      fs.writeFileSync(path.join(snapshots, `${name}.html`), html);
    }
  }
  for (const width of [1280, 390]) {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
    const before = await browser.evaluate(() => document.querySelector('.page-head').getBoundingClientRect().top);
    const waiting = ask();
    const open = await until(() => browser.evaluate(() => !!document.querySelector('#fleet-secret-value')));
    if (!open) throw new Error('secret modal never appeared');
    await browser.evaluate(async () => { await Promise.all(document.querySelector('[role=dialog]').getAnimations().map(a => a.finished)); });
    const shape = await browser.evaluate(() => {
      const dialog = document.querySelector('[role=dialog]'), box = dialog.getBoundingClientRect();
      const input = document.querySelector('#fleet-secret-value');
      return { text: dialog.innerText, type: input.type, bottom: box.bottom, width: box.width, left: box.left,
        gap: document.querySelector('.secret-form footer').getBoundingClientRect().top - document.querySelector('#secret-scope').getBoundingClientRect().bottom,
        top: document.querySelector('.page-head').getBoundingClientRect().top, hidden: document.documentElement.scrollWidth <= innerWidth };
    });
    if (width === 1280) results.set(labels[0], shape.type === 'password' && ['billing-svc', 'ACME_API_KEY', 'Access acme-api', 'Save', 'Decline'].every(s => shape.text.includes(s)) && shape.width < 800 && shape.left > 0);
    if (width === 1280) results.set(labels[4], shape.gap <= 32);
    else {
      results.set(labels[1], Math.abs(shape.bottom - 900) < 1 && Math.abs(shape.width - 390) < 1 && Math.abs(shape.top - before) < 1 && shape.hidden);
      if (!results.get(labels[1])) console.error('phone geometry', JSON.stringify({ ...shape, text: undefined, before }));
    }
    await browser.evaluate(() => { const input = document.querySelector('#fleet-secret-value'); input.value = 'sk-test-acme-0000'; document.querySelector('.secret-input button').click(); });
    const shown = await browser.evaluate(() => document.querySelector('#fleet-secret-value').type === 'text');
    await browser.evaluate(() => document.querySelector('.secret-input button').click());
    await capture(`${width}-secret-request`);
    // A slow failed response must show pending feedback and preserve the input for retry.
    await browser.evaluate(() => {
      window.secretOriginalFetch = window.fetch;
      window.fetch = (url, opts) => String(url).includes('/api/secrets/answer')
        ? new Promise(r => setTimeout(() => r(new Response('{"ok":false}', { status: 500, headers: { 'Content-Type': 'application/json' } })), 900))
        : window.secretOriginalFetch(url, opts);
      document.querySelector('.secret-form').requestSubmit();
    });
    await sleep(300);
    const pending = await browser.evaluate(() => /Saving/.test(document.querySelector('.secret-form').textContent));
    await capture(`${width}-pending`);
    await until(() => browser.evaluate(() => !!document.querySelector('.secret-form .err')));
    const retry = await browser.evaluate(() => {
      window.fetch = window.secretOriginalFetch;
      return document.querySelector('#fleet-secret-value').value === 'sk-test-acme-0000';
    });
    await capture(`${width}-error`);
    if (!retry) await browser.evaluate(() => { document.querySelector('#fleet-secret-value').value = 'sk-test-acme-0000'; });
    await browser.evaluate(() => document.querySelector('.secret-form').requestSubmit());
    last = await waiting;
    await until(() => browser.evaluate(() => !document.querySelector('#fleet-secret-value')));
    const leaked = await browser.evaluate(() => document.body.innerText.includes('sk-test-acme-0000') || JSON.stringify({ ...localStorage, ...sessionStorage }).includes('sk-test-acme-0000'));
    results.set(labels[2], (width === 1280 || results.get(labels[2])) && shown && pending && retry && last.code === 0 && last.out.trim() === 'saved ACME_API_KEY' && !leaked);
  }
  await until(() => browser.evaluate(() => !!document.querySelector('.secret-row')));
  // Settings with its list unreachable, as across a daemon restart: what it says, and that the
  // saved rows stay where they were while it comes and goes. Still at 390 from the loop above.
  const panel = () => browser.evaluate(() => {
    const row = document.querySelector('.secret-row'), box = row.closest('.panel');
    row.closest('.panel').scrollIntoView();
    return { said: [...box.querySelectorAll('.err')].filter(n => getComputedStyle(n).visibility === 'visible').map(n => n.textContent).join(''),
      top: row.getBoundingClientRect().top - box.getBoundingClientRect().top, height: box.getBoundingClientRect().height };
  });
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const still = (a, b) => Math.abs(a.top - b.top) < 1 && Math.abs(a.height - b.height) < 1;
  await until(() => browser.evaluate(() => !document.querySelector('[role=dialog]')));
  const good = await panel();
  await shot('390-secrets-list-ok');
  await browser.evaluate(() => {
    window.secretOriginalFetch = window.fetch;
    window.fetch = (url, opts) => /\/api\/secrets($|\?)/.test(String(url))
      ? Promise.reject(new TypeError('Failed to fetch')) : window.secretOriginalFetch(url, opts);
  });
  await until(async () => (await panel()).said);
  const down = await panel();
  await shot('390-secrets-list-failed');
  await browser.evaluate(() => { window.fetch = window.secretOriginalFetch; });
  const cleared = await until(async () => !(await panel()).said);
  results.set(labels[5], good.said === '' && /could not load/i.test(down.said) && /retry/i.test(down.said) && !/pending/i.test(down.said) && !!cleared);
  if (!results.get(labels[5])) console.error('list message', JSON.stringify({ good: good.said, down: down.said, cleared: !!cleared }));
  const forget = async () => {
    await browser.evaluate(() => document.querySelector('.secret-row button').click());
    await until(() => browser.evaluate(() => !!document.querySelector('[role=dialog] .btn.danger')));
    await browser.evaluate(() => document.querySelector('[role=dialog] .btn.danger').click());
  };
  await browser.evaluate(() => {
    window.fetch = (url, opts) => String(url).includes('/api/secrets/forget')
      ? Promise.reject(new TypeError('Failed to fetch')) : window.secretOriginalFetch(url, opts);
  });
  await forget();
  const told = await until(() => browser.evaluate(() => !document.querySelector('[role=dialog]') && [...document.querySelectorAll('.toast')].map(n => n.textContent).join(' ')));
  const refused = await panel();
  await shot('390-secrets-delete-failed');
  await browser.evaluate(() => { window.fetch = window.secretOriginalFetch; });
  results.set(labels[6], !!told && still(good, down) && still(good, refused));
  results.set(labels[7], /could not delete the secret/i.test(told || '') && !/pending/i.test(told || ''));
  if (!results.get(labels[7])) console.error('delete message', JSON.stringify(told));
  if (!results.get(labels[6])) console.error('row geometry', JSON.stringify({ told: !!told, good, down, refused }));
  await forget();
  const removed = await until(() => browser.evaluate(() => !document.querySelector('.secret-row') && !document.querySelector('[role=dialog]')));
  results.set(labels[3], !!removed && errors.length === 0);
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 375, height: 667, deviceScaleFactor: 1, mobile: true });
  const long = ask('BILLING_SERVICE_API_KEY_FOR_ACME_API_AUTOMATION_ACCESS', 'Access acme-api for billing-svc. '.repeat(30));
  await until(() => browser.evaluate(() => !!document.querySelector('#fleet-secret-value')));
  await browser.evaluate(async () => { await Promise.all(document.querySelector('[role=dialog]').getAnimations().map(a => a.finished)); });
  const pinned = await browser.evaluate(() => {
    const body = document.querySelector('.secret-body'), footer = document.querySelector('.secret-form footer');
    const top = footer.getBoundingClientRect().top, page = document.scrollingElement.scrollTop;
    body.scrollTop = body.scrollHeight;
    const field = document.querySelector('#fleet-secret-value').getBoundingClientRect();
    return Math.abs(footer.getBoundingClientRect().top - top) < 1 && page === document.scrollingElement.scrollTop && field.top >= 0 && field.bottom <= top && top < innerHeight;
  });
  await capture('375-long-request');
  // Once it takes an answer (web/ui/ui.jsx useStill, which sheets-wait-check.mjs asks about).
  await until(() => browser.evaluate(() => document.querySelector('.secret-decline').getAttribute('aria-disabled') !== 'true'));
  await browser.evaluate(() => document.querySelector('.secret-decline').click());
  results.set(labels[1], results.get(labels[1]) && pinned && (await long).code === 3);
} catch (e) { console.error(e.message); }
finally {
  for (const p of waiters) p.kill('SIGKILL');
  if (browser) await browser.close();
  if (server) { const closed = new Promise(r => server.once('close', r)); server.kill('SIGTERM'); await closed; }
  fs.rmSync(dir, { recursive: true, force: true });
}
for (const [name, got] of results) console.log(`${name}\x1ftrue\x1f${got}`);
