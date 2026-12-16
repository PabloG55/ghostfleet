// Isolated regression paths for request lifetime, a signed two-host relay, and Keychain.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';
import * as P from '../../lib/peers.mjs';
import { createRequest } from '../../lib/secrets.mjs';
import { launch, findChrome } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mode = process.argv[2];
const labels = {
  lifetime: ['SIGTERM of a waiter leaves the ask pending', 'wait receives a later saved answer',
    'duplicate requests join one pending ask', 'cancel withdraws the ask', 'wait budget returns pending without expiring the ask'],
  pair: ['the authenticated phone sees the Mac ask with its host label', 'a signed pair relays an answer and only the Mac stores it',
    'the relay fleet directory and logs contain zero plaintext copies', 'every other secret path is refused across the pair',
    'paired forget deletes the name on its source host', 'the shared sheet labels the remote host on the authenticated relay',
    'browser Save on the relay answers only the source host'],
  keychain: ['macOS request save run forget uses only the throwaway Keychain'],
}[mode];
if (!labels) throw new Error('choose lifetime, pair, or keychain');
if (mode === 'keychain' && process.platform !== 'darwin') {
  console.log(`#SKIP\x1f${labels[0]}\x1fmacOS Keychain not available on this platform`); process.exit(0);
}
const out = new Map(labels.map(l => [l, false]));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-secret-review-'));
const kids = new Set(); const servers = []; let keychain, browser;
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt < 0 ? null : path.resolve(process.argv[shotsAt + 1]);
if (shots) fs.mkdirSync(shots, { recursive: true });
const snapshotsAt = process.argv.indexOf('--snapshots');
const snapshots = snapshotsAt < 0 ? null : path.resolve(process.argv[snapshotsAt + 1]);
if (snapshots) fs.mkdirSync(snapshots, { recursive: true });
const pause = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function host(name, key = '') {
  const home = path.join(temp, name), fleet = path.join(home, '.claude-personal/fleet');
  fs.mkdirSync(fleet, { recursive: true });
  // This owner already chose the whole app (web/ui/mode.jsx). A home with no choice opens on the
  // chooser after the unlock, and a page asked for by address waits behind it: "Settings did not open".
  fs.mkdirSync(path.join(home, '.config/ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/ghostfleet/ui-mode'), 'ghostfleet\n');
  const port = await freePort(), base = `http://localhost:${port}`, config = path.join(home, 'serve.json');
  const env = { ...process.env, HOME: home, CLAUDE_FLEET_DIR: fleet, CLAUDE_CONFIG_DIR: path.dirname(fleet),
    CLAUDE_FLEET_SLOT: 'billing-svc', CLAUDE_FLEET_SOCK: 'acme-api', CLAUDE_FLEET_AWAKE: 'off',
    GHOSTFLEET_SERVE_CONFIG: config, GHOSTFLEET_SERVE_AUDIT: path.join(fleet, 'audit.jsonl'), GHOSTFLEET_SECRET_FILE_KEY: '1' };
  delete env.GHOSTFLEET_SECRET_KEYCHAIN; delete env.CLAUDE_FLEET_SESSION;
  // SECRET_TICKING_CLOCK=1: every read of the clock, in these processes, is 5 ms after the last,
  // as two reads either side of a millisecond (or of a pause on a loaded runner) are.
  if (process.env.SECRET_TICKING_CLOCK) env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --import=data:text/javascript,${encodeURIComponent('const now = Date.now; let k = 0; Date.now = () => now() + (k += 5);')}`;
  if (key) { delete env.GHOSTFLEET_SECRET_FILE_KEY; env.GHOSTFLEET_SECRET_KEYCHAIN = key; }
  fs.writeFileSync(config, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], rate: { window: 60, read: 4000, write: 4000, auth: 100 } }));
  const log = fs.openSync(path.join(fleet, 'server.log'), 'w');
  const child = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] }); fs.closeSync(log); servers.push(child);
  const api = (method, route, body) => request(`http://127.0.0.1:${port}`, method, route, { body, headers: { host: `localhost:${port}`, origin: base } });
  for (let n = 0; n < 80; n++) { try { if ((await api('GET', '/healthz')).status === 200) break; } catch {} await pause(50); }
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), ...args], { env, encoding: 'utf8', timeout: 5000 });
  function waiter(...args) {
    const p = spawn(process.execPath, [path.join(root, 'bin/fleet-secret.mjs'), ...args], { env }); kids.add(p);
    let stdout = ''; p.stdout.on('data', b => { stdout += b; }); p.stderr.resume();
    const done = new Promise(r => p.once('close', (code, signal) => { kids.delete(p); r({ code, signal, stdout }); }));
    return { p, done };
  }
  async function pending(name) {
    for (let n = 0; n < 50; n++) { const r = await api('GET', '/api/secrets'); const row = r.json?.pending?.find(x => x.name === name); if (row) return row; await pause(50); }
    return null;
  }
  return { home, fleet, env, base, config, api, cli, waiter, pending };
}
const value = 'sk-test-acme-0000';
try {
  if (mode === 'lifetime') {
    const h = await host('acme-api');
    const a = h.waiter('request', 'ACME_API_KEY', 'Access acme-api', '--timeout', '5');
    const first = await h.pending('ACME_API_KEY');
    if (!first) throw new Error('ask did not appear');
    a.p.kill('SIGTERM'); await a.done;
    const after = (await h.api('GET', '/api/secrets')).json?.pending || [];
    // The ask's own hour, not the waiter's 5 s. Not to the millisecond: `at` and `expires` are two
    // reads of the clock, and a tick between them made this read 3600001 (SECRET_TICKING_CLOCK=1).
    out.set(labels[0], after.some(r => r.id === first.id) && Math.abs(first.expires - first.at - 3600000) < 1000);
    const wait = h.waiter('wait', 'ACME_API_KEY', '--timeout', '3');
    await pause(100);
    await h.api('POST', '/api/secrets/answer', { id: first.id, value });
    const saved = await wait.done;
    out.set(labels[1], saved.code === 0 && saved.stdout.trim() === 'saved ACME_API_KEY');
    const b = h.waiter('request', 'BILLING_PASSWORD', 'Access billing-svc', '--timeout', '5');
    const row = await h.pending('BILLING_PASSWORD');
    const duplicate = h.waiter('request', 'BILLING_PASSWORD', 'Access billing-svc', '--timeout', '0.15');
    const joined = await duplicate.done;
    const rows = (await h.api('GET', '/api/secrets')).json?.pending?.filter(x => x.name === 'BILLING_PASSWORD') || [];
    out.set(labels[2], joined.code === 5 && rows.length === 1 && rows[0].id === row.id);
    out.set(labels[4], joined.code === 5 && joined.stdout.trim() === 'pending BILLING_PASSWORD: the owner has not answered yet; run fleet-secret wait BILLING_PASSWORD to keep waiting');
    const cancelled = h.cli('cancel', 'BILLING_PASSWORD');
    out.set(labels[3], cancelled.status === 0 && !(await h.api('GET', '/api/secrets')).json?.pending?.some(x => x.name === 'BILLING_PASSWORD'));
    b.p.kill('SIGTERM'); await b.done;
  } else if (mode === 'pair') {
    const mac = await host('acme-api'), vm = await host('billing-svc');
    const shared = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000) };
    const vmToMac = 'a'.repeat(64), macToVm = 'b'.repeat(64);
    const peerMac = { ...shared, key: 'acme-api', label: 'acme-api', url: mac.base, out: vmToMac, in: macToVm };
    const peerVm = { ...shared, key: 'billing-svc', label: 'billing-svc', url: vm.base, out: macToVm, in: vmToMac };
    P.savePeers(P.peersFile(mac.config), { self: 'acme-api', peers: [peerVm] });
    P.savePeers(P.peersFile(vm.config), { self: 'billing-svc', peers: [peerMac] });
    // The simulated phone authenticates on the relay, not on the source host.
    const code = execFileSync(process.execPath, [path.join(root, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env: vm.env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
    fs.mkdirSync(path.join(vm.home, '.config/ghostfleet'), { recursive: true });
    fs.writeFileSync(path.join(vm.home, '.config/ghostfleet/local-trust'), 'off');
    const phone = new Authenticator({ rpId: 'localhost', origin: vm.base }); await phone.enroll(vm.base, code);
    const a = mac.waiter('request', 'ACME_API_KEY', 'Access acme-api', '--timeout', '10');
    const row = await mac.pending('ACME_API_KEY');
    const metadata = await phone.api(vm.base, 'GET', '/api/secrets');
    const remote = metadata.json?.pending?.find(r => r.id === row.id);
    out.set(labels[0], metadata.status === 200 && remote?.host === 'acme-api' && remote?.host_key === 'acme-api');
    const answer = await phone.api(vm.base, 'POST', '/api/secrets/answer', { id: row.id, host: 'acme-api', value });
    const done = await a.done;
    const run = mac.cli('run', 'ACME_API_KEY', '--', process.execPath, '-e', 'process.stdout.write(process.env.ACME_API_KEY)');
    out.set(labels[1], answer.status === 200 && done.code === 0 && run.stdout === '[secret:ACME_API_KEY]' && !fs.existsSync(path.join(vm.fleet, 'secrets.enc')) && !vm.cli('list').stdout.includes('ACME_API_KEY'));
    const files = fs.readdirSync(vm.home, { recursive: true }).map(x => path.join(vm.home, x)).filter(x => fs.statSync(x).isFile());
    out.set(labels[2], answer.status === 200 && files.every(f => !fs.readFileSync(f).includes(value)));
    const refused = [];
    for (const [method, route] of [['GET', '/api/secrets/value'], ['POST', '/api/secrets/request'], ['POST', '/api/secrets/run'], ['POST', '/api/secrets/cancel'], ['GET', '/api/secrets/answer']]) {
      const r = await P.peerRequest(peerMac, { method, pathq: route, body: method === 'POST' ? {} : undefined, onBehalf: 'phone' }); refused.push(r.status === 403);
    }
    const noPhone = await P.peerRequest(peerMac, { pathq: '/api/secrets', onBehalf: '' });
    out.set(labels[3], refused.every(Boolean) && noPhone.status === 403);
    const gone = await phone.api(vm.base, 'POST', '/api/secrets/forget', { name: 'ACME_API_KEY', host: 'acme-api' });
    out.set(labels[4], answer.status === 200 && run.stdout === '[secret:ACME_API_KEY]' && gone.status === 200 && !mac.cli('list').stdout.includes('ACME_API_KEY'));
    if (!findChrome()) {
      for (const l of labels.slice(5)) { out.delete(l); console.log(`#SKIP\x1f${l}\x1fno chrome on this machine`); }
    } else {
      createRequest(mac.fleet, { name: 'ACME_API_KEY', why: 'Access acme-api', session: 'billing-svc', sock: 'acme-api' });
      // The original waiter has exited; only two daemons and this browser are live.
      browser = await launch({ width: 1280, height: 900, scale: 1 });
      browser.onEvent((method, params) => { if (method === 'Runtime.exceptionThrown') console.error('relay page error', String(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text).split('\n')[0]); });
      // Start as the already-authenticated phone. Bootstrap probes must carry its bearer
      // too, before the app has restored its normal sessionStorage copy.
      await browser.call('Network.enable');
      await browser.call('Network.setExtraHTTPHeaders', { headers: { Authorization: `Bearer ${phone.token}` } });
      await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `sessionStorage.setItem(${JSON.stringify(`gf.session:${vm.base}`)}, ${JSON.stringify(JSON.stringify({ t: phone.token, exp: Date.now() / 1000 + 900 }))});` });
      await browser.call('Page.navigate', { url: `${vm.base}/#/settings` });
      for (let n = 0; n < 100; n++) { if (await browser.evaluate(() => !!document.querySelector('#fleet-secret-value'))) break; await pause(100); }
      if (!await browser.evaluate(() => !!document.querySelector('#fleet-secret-value'))) throw new Error('secret sheet did not open on the authenticated relay');
      await browser.call('Network.setExtraHTTPHeaders', { headers: {} });
      // The scope line is the words table's own sentence with this host in it, so a rewording
      // of the sentence does not read as the host label going missing.
      const scopeLine = en['secrets.scopeHost'].replace('{host}', 'acme-api');
      const labeled = await browser.evaluate((want) => document.querySelector('.secret-meta')?.textContent.endsWith(' · acme-api') && document.querySelector('#secret-scope')?.textContent.trim() === want, scopeLine);
      out.set(labels[5], labeled);
      await browser.evaluate(() => { const input = document.querySelector('#fleet-secret-value'); if (input) input.value = 'sk-test-acme-0000'; });
      if (shots || snapshots) for (const width of [1280, 390]) {
        await browser.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
        await pause(300);
        if (shots) {
          const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(shots, `${width}-secret-request.png`), Buffer.from(data, 'base64'));
        }
        if (snapshots) {
          const html = await browser.evaluate(async () => {
            const copy = document.documentElement.cloneNode(true);
            copy.querySelectorAll('script').forEach(n => n.remove());
            copy.querySelector('.app').replaceChildren(copy.querySelector('.secret-request'));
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
          fs.writeFileSync(path.join(snapshots, `${width}-secret-request.html`), html);
        }
      }
      await browser.evaluate(() => { document.querySelector('#fleet-secret-value').value = 'sk-test-acme-0000'; document.querySelector('.secret-form').requestSubmit(); });
      let savedOnMac = false;
      for (let n = 0; n < 60; n++) {
        const r = await mac.api('GET', '/api/secrets');
        if (r.json?.secrets?.some(s => s.name === 'ACME_API_KEY')) { savedOnMac = true; break; }
        await pause(100);
      }
      const stillClean = fs.readdirSync(vm.home, { recursive: true }).map(x => path.join(vm.home, x)).filter(x => fs.statSync(x).isFile()).every(f => !fs.readFileSync(f).includes(value));
      out.set(labels[6], savedOnMac && stillClean && !fs.existsSync(path.join(vm.fleet, 'secrets.enc')));
    }
  } else {
    // Never run an old backend unaware of the override: it would open the login Keychain.
    if (!fs.readFileSync(path.join(root, 'lib/secrets.mjs'), 'utf8').includes('GHOSTFLEET_SECRET_KEYCHAIN')) throw new Error('isolated Keychain override is not implemented');
    keychain = path.join(temp, 'acme-api.keychain-db');
    const password = 'test-only-acme-keychain-password';
    execFileSync('/usr/bin/security', ['create-keychain', '-p', password, keychain], { stdio: 'ignore' });
    execFileSync('/usr/bin/security', ['unlock-keychain', '-p', password, keychain], { stdio: 'ignore' });
    const h = await host('acme-api', keychain);
    const a = h.waiter('request', 'ACME_API_KEY', 'Access acme-api', '--timeout', '10');
    const row = await h.pending('ACME_API_KEY');
    const save = await h.api('POST', '/api/secrets/answer', { id: row.id, value });
    const result = await a.done;
    const run = h.cli('run', 'ACME_API_KEY', '--', process.execPath, '-e', 'process.stdout.write(process.env.ACME_API_KEY)');
    const forgot = h.cli('forget', 'ACME_API_KEY');
    out.set(labels[0], save.status === 200 && result.code === 0 && run.status === 0 && run.stdout === '[secret:ACME_API_KEY]' && forgot.status === 0 && !h.cli('list').stdout.includes('ACME_API_KEY') && !fs.existsSync(path.join(h.fleet, 'secrets.key')) && !fs.readFileSync(path.join(h.fleet, 'secrets.enc')).includes(value));
  }
} catch (e) { console.error(e.message); }
finally {
  for (const p of kids) p.kill('SIGKILL');
  if (browser) await browser.close();
  for (const p of servers) { const done = new Promise(r => p.once('close', r)); p.kill('SIGTERM'); await done; }
  if (keychain && fs.existsSync(keychain)) execFileSync('/usr/bin/security', ['delete-keychain', keychain], { stdio: 'ignore' });
  fs.rmSync(temp, { recursive: true, force: true });
}
for (const [name, result] of out) console.log(`${name}\x1ftrue\x1f${result}`);
