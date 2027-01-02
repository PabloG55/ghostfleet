#!/usr/bin/env node
// THE UPDATE BUTTON, end to end: Settings' notice and sheet (web/ui/update.jsx) → fleet-serve's
// /api/update → bin/fleet-update, in a scratch HOME and a scratch runtime, against a fake npm
// registry and a fake npx. Never the real ones: the stub npx is first on the daemon's PATH, npm's
// own registry setting points at the fake as well, and nothing is ever published.
//
// The scratch daemon runs under a stand-in for the Windows keepalive
// (installer/windows/setup/linux/keepalive): it writes the daemon's pid where the keepalive does and
// starts it again whenever it exits. That is the restart fleet-update makes on Windows, and it is the
// daemon dying under the very screen that asked for it, so the reconnect is tested against a real
// restart rather than a pretend one.
//
// Each claim both ways: no update → no notice, an update → the notice; refused callers → refused AND
// in the log, the owner → it runs; the run → a new process on the new version, said on the sheet; a
// registry that stops answering → a sentence, nothing installed, nothing restarted.
//   UPDATE_SHOTS=<dir>  also photograph the notice and the sheet in English and Spanish, 390 and 1280 wide
//   UPDATE_BREAK=<name> run with one piece of the scratch runtime deliberately broken (BREAKS below)
// Prints rows: name \x1f want \x1f got.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request } from './serve-client.mjs';
import { launch, sleep, bypassWorker } from '../../lib/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-update-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const SHOTS = process.env.UPDATE_SHOTS || '';
const BREAK = process.env.UPDATE_BREAK || '';
const home = path.join(tmp, 'home'), rt = path.join(tmp, 'rt'), stub = path.join(tmp, 'stub');
const cfg = path.join(home, '.config/ghostfleet');
const pidFile = path.join(home, '.local/state/ghostfleet-windows/fleet-serve.pid');
const npxLog = path.join(tmp, 'npx.log');
const env = { ...process.env, HOME: home, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl'),
  // No launchd job here, so fleet-update takes the keepalive's way — the stand-in below.
  GHOSTFLEET_LAUNCH_AGENTS: path.join(tmp, 'agents'), PATH: `${stub}:${process.env.PATH}` };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
// The profile too: run from inside a fleet session, the inherited one is the owner's real one, and
// the daemon would list (and Settings show) its real keys. A scratch profile under the scratch HOME.
env.CLAUDE_CONFIG_DIR = path.join(home, '.claude-personal'); delete env.GHOSTFLEET_SECRET_KEYCHAIN;
let latest = '0.7.0', down = false, daemon = null, starts = 0, stopping = false, browser;
const readTrim = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const audit = () => readTrim(env.GHOSTFLEET_SERVE_AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(r => r.verb === 'update');
const npxCalls = () => readTrim(npxLog).split('\n').filter(Boolean);
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  do { const v = await fn(); if (v) return v; await sleep(100); } while (Date.now() < end);
  return false;
}
const freePort = async (host = '127.0.0.1') => { const f = net.createServer(); await new Promise(r => f.listen(0, host, r)); const p = f.address().port; await new Promise(r => f.close(r)); return p; };

// The keepalive's stand-in: start fleet-serve, write its pid where the real one does, start it again when it
// exits — after two seconds, the shortest the real one waits.
function keepalive() {
  const log = fs.openSync(path.join(tmp, 'server.log'), 'a');
  daemon = spawn(process.execPath, [path.join(rt, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  starts++;
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, `${daemon.pid}\n`);
  const me = daemon;
  me.on('exit', () => { if (daemon === me) { try { fs.rmSync(pidFile); } catch {} if (!stopping) setTimeout(keepalive, 2000); } });
}

try {
  // ── the scratch install: a runtime with no clone behind it, so it is the npm kind ──
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude/fleet'), { recursive: true });
  fs.mkdirSync(path.join(env.CLAUDE_CONFIG_DIR, 'fleet'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'acme-api'));
  fs.mkdirSync(rt);
  for (const d of ['bin', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(root, d), path.join(rt, d), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(rt, 'package.json'));
  // UPDATE_BREAK: one piece of the scratch runtime deliberately broken, to watch the rows that guard
  // it go red. The repo is never touched. A break whose text is no longer there is a red row of its
  // own: a break that quietly breaks nothing would make every row look like it guards something.
  const BREAKS = {
    'helper-gate': ['bin/fleet-serve.mjs', 'if (body && body.by != null) {', 'if (false) {'],
    'refusal-unlogged': ['bin/fleet-serve.mjs', "row('refused', 'a helper may not update the computer — only its owner, from Settings');", ''],
    'check-blind': ['bin/fleet-update', 'ver_gt "$latest" "$cur" && { avail=1; behind=1; }', 'false && { avail=1; behind=1; }'],
    'fetch-ignored': ['bin/fleet-update', '"$src" --npm-refresh >/dev/null 2>&1 || { failed fetch;', '"$src" --npm-refresh >/dev/null 2>&1 || true || { failed fetch;'],
    'no-restart': ['bin/fleet-update', 'if kill -TERM "$kpid"', 'if kill -0 "$kpid"'],
    'busy-killed': ['bin/fleet-update', '"$RESTART" --all --idle-only --yes', '"$RESTART" --all --yes'],
  };
  if (BREAK) {
    const [file, from, to] = BREAKS[BREAK] || [];
    const f = file && path.join(rt, file), text = f ? fs.readFileSync(f, 'utf8') : '';
    is(`the break ${BREAK} found what it breaks`, true, !!from && text.includes(from));
    if (from) fs.writeFileSync(f, text.replace(from, to));
  }
  fs.writeFileSync(path.join(rt, '.version'), '0.7.0\n');
  fs.writeFileSync(path.join(cfg, 'projects'), `acme-api\t${tmp}/acme-api\twork\n`);
  fs.writeFileSync(path.join(cfg, 'ui-mode'), 'ghostfleet\n');
  fs.writeFileSync(path.join(rt, 'bin/fleet-grid.mjs'), `// '--json'\nconsole.log(JSON.stringify(${JSON.stringify({ project: 'acme-api', cards: [], free_worktrees: [], sessions: [], counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: 0 } })}));\n`);
  // THE FAKE NPX. It is what `npx -y ghostfleet-cli@latest` would do to a runtime, cut to the part
  // that is seen from outside: the runtime holds the new release. It takes three seconds, as a real
  // one takes many: longer than one of the sheet's reads, so the install step is on screen for one.
  fs.mkdirSync(stub);
  fs.writeFileSync(path.join(stub, 'npx'), `#!/bin/sh\necho "$*" >> '${npxLog}'\nsleep 3\nprintf '%s\\n' "$(cat '${tmp}/registry-latest')" > '${rt}/.version'\n`, { mode: 0o755 });
  // A test that broke fleet-restart would otherwise reach whatever fleet is on this machine: there is none
  // under this TMUX_TMPDIR, and this stub makes sure the run never asks for one.
  fs.writeFileSync(path.join(stub, 'fleet-restart'), `#!/bin/sh\necho "$*" >> '${tmp}/restart.log'\n`, { mode: 0o755 });

  // THE FAKE REGISTRY: /ghostfleet-cli/latest, saying `latest`; `down` drops the connection unanswered.
  const regPort = await freePort();
  const registry = http.createServer((req, res) => {
    if (down) return req.socket.destroy();
    if (req.url === '/ghostfleet-cli/latest') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ name: 'ghostfleet-cli', version: latest })); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => registry.listen(regPort, '127.0.0.1', r));
  registry.unref();
  const setLatest = (v) => { latest = v; fs.writeFileSync(path.join(tmp, 'registry-latest'), `${v}\n`); };
  setLatest('0.7.0');
  env.GHOSTFLEET_NPM_REGISTRY = `http://127.0.0.1:${regPort}`;
  env.npm_config_registry = env.GHOSTFLEET_NPM_REGISTRY;

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`, origin = `http://localhost:${port}`;
  const cli = (...args) => spawn(process.execPath, [path.join(rt, 'bin/fleet-serve.mjs'), ...args], { env, stdio: 'ignore' });
  await new Promise((r) => cli('init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', origin).on('exit', r));
  const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG));
  c.origins.push('https://box.example.ts.net', origin);
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  fs.writeFileSync(path.join(cfg, 'local-trust'), 'on\n');
  const healthy = () => request(base, 'GET', '/healthz').then(r => r.status === 200, () => false);
  keepalive();
  if (!await until(healthy)) throw new Error('scratch server never answered');
  const local = { host: `localhost:${port}`, origin };
  const call = (method, route, headers = local, body) => request(base, method, route, { headers, body });
  // A restart by hand, as the keepalive would see one: the next check is that new process's own.
  const restart = async () => {
    const old = daemon.pid;
    process.kill(old, 'SIGTERM');
    return until(async () => daemon.pid !== old && await healthy(), 30000);
  };

  // ── 1. NO UPDATE: npm's latest is what is installed ─────────────────────────────
  const g1 = (await call('GET', '/api/update')).json || {};
  is('no update: the check reads the registry and says so', ['npm', '0.7.0', '0.7.0', false],
     [g1.check?.kind, g1.current?.version, g1.check?.latest, g1.check?.available]);

  browser = await launch({ width: 390, height: 844, scale: 2, mobile: true });
  await bypassWorker(browser);
  const view = async (width, lang) => {
    await browser.call('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 844 : 860, deviceScaleFactor: 2, mobile: width < 600 });
    await browser.call('Page.navigate', { url: `${origin}/#/settings` });
    await until(() => browser.evaluate(() => !!document.querySelector('.app')));
    await browser.evaluate((l) => { localStorage.setItem('gfw.lang', l); }, lang);
    await browser.call('Page.reload', {});
    await until(() => browser.evaluate(() => !!document.querySelector('.app') && location.hash === '#/settings'));
    return until(() => browser.evaluate(() => [...document.querySelectorAll('.settings .panel h2')].length >= 3), 10000);
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const notice = () => browser.evaluate(() => {
    const n = document.querySelector('.update-notice');
    return n ? { text: n.querySelector('p')?.textContent.trim(), button: n.querySelector('button')?.textContent.trim() } : null;
  });
  const sheet = () => browser.evaluate(() => {
    const b = document.querySelector('.update-body');
    if (!b) return null;
    return { steps: [...b.querySelectorAll('.update-steps li')].map(li => li.className), said: b.querySelector('.update-said')?.textContent.trim(),
      buttons: [...b.querySelectorAll('footer button')].map(x => x.textContent.trim()) };
  });
  await view(390, 'en');
  // The notice is drawn only once the computer has answered, so "no notice" is asked after that answer.
  await until(() => browser.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.includes('/api/update'))), 8000);
  await sleep(800);
  is('no update: Settings shows no notice', null, await notice());

  // ── 2. AN UPDATE: npm's latest is newer ────────────────────────────────────────────
  setLatest('0.7.1');
  if (!await restart()) throw new Error('the scratch server did not come back after a restart');
  const g2 = (await call('GET', '/api/update')).json || {};
  is('an update: the check says there is one', ['0.7.0', '0.7.1', true, ''], [g2.current?.version, g2.check?.latest, g2.check?.available, g2.check?.why]);
  await view(390, 'en');
  const n2 = await until(notice, 10000);
  is('an update: Settings shows the notice, with the version and one button', ['A new version of ghostfleet is ready: 0.7.1.', 'Update'], [n2?.text, n2?.button]);
  is('...and in the panel that shows the computer (About)', 'About',
     await browser.evaluate(() => document.querySelector('.update-notice')?.closest('.panel')?.querySelector('h2')?.textContent.trim()));

  // ── 3. REFUSED CALLERS: refused, logged, and nothing started ───────────────────────
  const pid0 = daemon.pid;
  const ghost = await call('POST', '/api/update', local, { by: { sock: 'cf-acme-api', slot: 'steady-heron' } });
  is('refused: a helper naming itself, on this machine', 403, ghost.status);
  const app = await call('POST', '/api/update', { host: 'box.example.ts.net', origin: 'https://box.example.ts.net', authorization: 'Bearer gfa_0123456789abcdef0123456789abcdef' }, {});
  is('refused: a connected app\'s bearer, or anyone with no session', 401, app.status);
  // Asked in a process of its own, under the scratch HOME: importing the daemon reads its paths from it.
  const pa = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { pairAllows } from ${JSON.stringify(path.join(rt, 'bin/fleet-serve.mjs'))}; console.log(JSON.stringify([pairAllows('GET', '/api/update', null), pairAllows('POST', '/api/update', {})]));`],
    { env, encoding: 'utf8' }).trim();
  is('refused: a paired machine may neither read nor start it', '[false,false]', pa.split('\n').pop());
  is('refused: ...and each refusal is in the log', ['refused', 'refused'], audit().map(r => r.result));
  is('refused: ...and nothing ran', [0, pid0, false], [npxCalls().length, daemon.pid, fs.existsSync(path.join(cfg, 'update-job'))]);

  // ── 4. THE RUN, from the button: progress, the daemon restarting under it, the new version ──
  // With `behind`, another tab is opened in front of the sheet while the new version installs, and
  // closed once the computer is back: what the sheet asked for in between is counted.
  const run = async (width, lang, tag, { behind = false } = {}) => {
    const startsBefore = starts, pidBefore = daemon.pid;
    await until(notice, 10000);
    if (SHOTS) {
      // Settings is taller than a phone, and main.main is what scrolls it: bring the panel the
      // notice sits in up into view, where a person scrolling to About would see it. A wheel first,
      // as a person's scroll begins: until the page has been moved by hand, Settings' index holds
      // it on the panel it opened at and puts it back there whenever a panel finishes loading.
      await browser.evaluate(() => {
        const m = document.querySelector('main.main'), p = document.querySelector('.update-notice')?.closest('.panel');
        if (!m || !p) return;
        m.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
        m.scrollTop += p.getBoundingClientRect().top - m.getBoundingClientRect().top - 24;
      });
      await sleep(250); await shot(`${tag}-notice`);
    }
    await browser.evaluate(() => document.querySelector('.update-notice button')?.click());
    // Every state the sheet passes through, in order: which step is current, and what it says then.
    const seen = [], said = {};
    let opened = false, done = null, asked = null;
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      const s = await sheet();
      if (s) opened = true;
      const at = s ? s.steps.indexOf('now') : -1;
      if (at >= 0 && seen[seen.length - 1] !== at) {
        seen.push(at); said[at] = s.said;
        if (at === 1 || at === 2) { await sleep(120); await shot(`${tag}-${at === 1 ? 'installing' : 'restarting'}`); }
      }
      if (behind && asked === null && at === 1) {
        const reads = () => browser.evaluate(() => window.__reads);
        await browser.evaluate(() => { const f = window.fetch; window.__reads = 0; window.fetch = (u, o) => { if (String((u && u.url) || u).includes('/api/update')) window.__reads++; return f(u, o); }; });
        const before = await until(reads, 5000);                    // it does ask, while it is looked at
        const tab = await browser.newTab();
        await until(() => browser.evaluate(() => document.hidden));
        const n0 = await reads();
        const back = await until(async () => starts > startsBefore && await healthy(), 30000);
        asked = `${before ? 'asks' : 'asks nothing'} in front, ${await reads() - n0} behind, ${back ? 'the computer back' : 'the computer not back'}`;
        await browser.call('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
      }
      if (s && /0\.7\.1/.test(s.said || '')) { done = s; break; }
      await sleep(100);
    }
    let away = null;
    if (done) {
      // As long as a read that got no answer takes to be said (6 s), so that a list still failing is seen.
      await sleep(7000);
      away = await browser.evaluate(() => document.querySelector('.demo-bar.off')?.textContent.trim() || '');
      await shot(`${tag}-done`);
    }
    return { opened, seen, said, done, away, asked, restarted: starts - startsBefore, newPid: daemon.pid !== pidBefore };
  };
  const r4 = await run(390, 'en', 'en-390');
  is('the run: the sheet opens on the tap', true, r4.opened);
  is('the run: it shows the steps as they go, in order: download, install, restart', [0, 1, 2], r4.seen);
  is('the run: ...and while the computer restarts, says so', 'Your computer is restarting ghostfleet. This reconnects by itself in a few seconds.', r4.said[2]);
  is('the run: the computer\'s ghostfleet restarted under it, once', [1, true], [r4.restarted, r4.newPid]);
  is('the run: the sheet came back on its own and says the new version', "Done. You're on version 0.7.1. Last step: reload this page.", r4.done?.said);
  is('the run: ...and nothing else on the screen still says the computer is away', '', r4.away);
  is('the run: ...with every step ticked and Reload as its one primary', [['done', 'done', 'done', 'done'], ['Close', 'Reload page']], [r4.done?.steps, r4.done?.buttons]);
  const g4 = (await call('GET', '/api/update')).json || {};
  is('the run: the daemon that answers is the new version, started after the run', ['0.7.1', true],
     [g4.current?.version, g4.current?.started >= g4.job?.started]);
  is('the run: npm was asked once, for the latest', ['-y ghostfleet-cli@latest'], npxCalls());
  is('the run: sessions were asked to restart only when idle', ['--all --idle-only --yes'], readTrim(path.join(tmp, 'restart.log')).split('\n').filter(Boolean));
  const ran = audit().filter(r => r.result === 'ran');
  is('the run: the owner\'s tap is in the log as ran, from this machine', [1, 'local'], [ran.length, ran[0]?.confirmed]);
  is('the run: the notice is gone once it is installed', null, await (async () => {
    await browser.evaluate(() => [...document.querySelectorAll('.update-body footer button')].find(b => b.textContent.trim() === 'Close')?.click());
    await sleep(1200); return notice();
  })());

  // ── 4b. THE SAME RUN in the app installed on a phone's home screen ─────────────────
  // That app goes on running the client it cached until it is closed and opened again, so a reload
  // is the wrong last step there: Done has to say how to relaunch it, with no Reload button.
  fs.writeFileSync(path.join(rt, '.version'), '0.7.0\n');
  if (!await restart()) throw new Error('the scratch server did not come back after a restart');
  const { identifier: asApp } = await browser.call('Page.addScriptToEvaluateOnNewDocument',
    { source: "Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });" });
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await view(390, 'es');
  const r4b = await run(390, 'es', 'es-390-app', { behind: true });
  // A read is use: a sheet left open behind another app would keep the phone signed in.
  is('installed on a phone: put behind another app while it updates, the sheet asks the computer nothing until it is back in front',
     'asks in front, 0 behind, the computer back', r4b.asked);
  is('installed on a phone: Done says to close the app and open it again, in plain words',
     'Listo. Ya tienes la versión 0.7.1. Último paso: cierra esta app y vuelve a abrirla (deslízala hacia arriba y luego toca su ícono).', r4b.done?.said);
  is('installed on a phone: ...with one button to finish, and no Reload', ['Listo'], r4b.done?.buttons);
  await browser.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: asApp });
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: false });

  // ── 5. A FAILURE PART WAY: the registry stops answering after the check said yes ───
  fs.writeFileSync(path.join(rt, '.version'), '0.7.0\n');
  if (!await restart()) throw new Error('the scratch server did not come back after a restart');
  await view(390, 'en');
  await until(notice, 10000);
  down = true;
  const pid5 = daemon.pid, calls5 = npxCalls().length;
  await browser.evaluate(() => document.querySelector('.update-notice button')?.click());
  const f5 = await until(async () => { const s = await sheet(); return s && s.steps.includes('bad') ? s : null; }, 30000);
  await sleep(250); await shot('en-390-failed');
  is('a failure: the sheet says it in a sentence, and that nothing changed', "Couldn't download the update: your computer couldn't reach the internet. Nothing was changed.", f5?.said);
  is('a failure: ...and offers to try again', ['Close', 'Try again'], f5?.buttons);
  is('a failure: nothing was installed and nothing restarted', [calls5, '0.7.0', pid5], [npxCalls().length, readTrim(path.join(rt, '.version')), daemon.pid]);
  is('a failure: the run recorded why', ['failed', 'fetch'], (() => { const kv = Object.fromEntries(readTrim(path.join(cfg, 'update-job')).split('\n').map(l => l.split('='))); return [kv.phase, kv.code]; })());
  down = false;

  // ── the photographs: both languages, phone and desk ─────────────────────────────────
  if (SHOTS) {
    for (const [width, lang] of [[390, 'es'], [1280, 'en'], [1280, 'es']]) {
      fs.writeFileSync(path.join(rt, '.version'), '0.7.0\n');
      if (!await restart()) throw new Error('the scratch server did not come back after a restart');
      await view(width, lang);
      await run(width, lang, `${lang}-${width}`);
      fs.writeFileSync(path.join(rt, '.version'), '0.7.0\n');
      if (!await restart()) throw new Error('the scratch server did not come back after a restart');
      await view(width, lang);
      await until(notice, 10000);
      down = true;
      await browser.evaluate(() => document.querySelector('.update-notice button')?.click());
      await until(async () => { const s = await sheet(); return s && s.steps.includes('bad'); }, 30000);
      await sleep(250); await shot(`${lang}-${width}-failed`);
      down = false;
    }
  }
} catch (e) {
  if (/no chrome:/.test(String(e))) rows.push('#SKIP\x1fthe update button in a browser\x1fno chrome installed');
  else { console.error(e); rows.push(['the update helper ran to the end', '"yes"', JSON.stringify(String(e.message || e))].join('\x1f')); }
} finally {
  stopping = true;
  try { await browser?.close(); } catch {}
  try { if (daemon && daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGTERM'); } catch {}
  // A run this helper started is the helper's to stop: a failed row must not leave one behind. By its
  // own pid, and only while that pid still names a fleet-update — a finished run's pid is reused.
  const kv = Object.fromEntries(readTrim(path.join(cfg, 'update-job')).split('\n').map(l => l.split('=')));
  try {
    const who = Number(kv.pid) > 0 ? execFileSync('ps', ['-o', 'command=', '-p', String(Number(kv.pid))], { encoding: 'utf8' }) : '';
    if (/fleet-update/.test(who)) process.kill(Number(kv.pid), 'SIGTERM');
  } catch {}
  await sleep(300);
  if (process.env.UPDATE_KEEP) console.error(`kept: ${tmp}`); else rmDir(tmp);
}
for (const r of rows) console.log(r);
process.exit(0);
