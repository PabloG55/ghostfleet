#!/usr/bin/env node
// test/helpers/relay-app-check.mjs — Connect a phone through a relay, from the computer's own app,
// end to end: the join code relay-admin printed, pasted into the sheet; the relay's QR drawn in that
// same sheet; a phone pairing from what the QR holds; and the client in that phone's frame speaking
// the phone's language.
//
//     node test/helpers/relay-app-check.mjs [<shots dir>]
//
// One "name <US> want <US> got" row per check, or one #SKIP with no Chrome or vite. Everything it
// runs is its own and is stopped by the pid it was given: the relay (ee/relay/server.mjs, a process
// of its own on loopback, with its own port and data directory), one fleet-serve under a HOME of its
// own, the bootstrap built as it ships (scripts/build-relay.mjs), and three headless Chromes: the
// computer's app and two iPhones. `tailscale` is a stand-in first on the daemon's PATH, whose Serve
// serves the test's name; the tailnet is taken away and given back through the config, as
// pair-qr-check.mjs does. So is `claude`, which answers nothing: the app offers a sign-in to Claude
// once per device, and opening it starts a real Claude in a pane of the test's own fleet, which
// outlived the run when it was let (the test's tmux servers are ended at the end, by name, too).
//
// EVERY QR IS READ BY jsQR, from the SVG the sheet drew, and the phone opens what was read.
//
// THE PHONE'S LANGUAGE. A sandboxed frame does not see the page's language override (measured:
// Emulation.setUserAgentOverride's acceptLanguage on the page leaves the frame at the browser's
// --accept-lang), so each iPhone is a browser of one language holding a page of the other. The
// client in the frame can then follow the page only if the page tells it, which is the question:
// a page in Spanish in a browser set to English gets a Spanish client, the other way round gets an
// English one, and a language chosen in that machine's settings beats both.
//   WATCHED RED, one at a time: the page's language left out of the frame's boot (loader.js), the
// boot's language not read by the client (web/ui/lang.js), the machine's saved choice read after
// the page's, the sheet's check of a pasted code before the passkey, and the relay's QR drawn with
// the tailnet's typed code under it, and one line above both QRs.
//
// A COMPUTER THAT JOINS BY ITSELF comes first (`relay_self` in this machine's serve.json, the switch of
// lib/relay/join-code.mjs), and leaves the relay again: everything after it is the sheet with the switch off,
// on the same computer, and those rows are the ones that were here before there was a switch.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { rmDir } from './reap.mjs';
import { launch, sleep } from '../../lib/browser.mjs';
import { joinCode, parseJoinCode, RELAY_BY_ITSELF } from '../../lib/relay/join-code.mjs';
import { TABLES } from '../../web/relay/src/words.js';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.argv[2] ? path.resolve(process.argv[2]) : null;
const US = '\x1f';
const WORDS = { en, es };
const rows = [];
// A wait that ran out (until, below) is kept until the next row, and a row that is red names it:
// the line that waited and what it waited for. Some waits only settle the page and may run out on
// a green run, so it is said only where a row is red. It used to be said nowhere: until() answered
// a bare falsy value, and a red row read as "nothing happened" with no hint which wait was unmet.
const waited = [];
const is = (name, want, got) => {
  const w = JSON.stringify(want), g = JSON.stringify(got);
  const why = w !== g && waited.length ? ` (${waited.join('; ')})`.replace(/[\x00-\x1f]+/g, ' ') : '';
  waited.length = 0;
  rows.push(name + US + w + US + g + why);
};
const skip = (what, why) => { rows.push('#SKIP' + US + what + US + why); };
const cleanups = [];
const done = async (code = 0) => {
  for (const f of cleanups.reverse()) { try { await f(); } catch {} }
  console.log(rows.join('\n'));
  process.exit(code);
};
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); done(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); done(1); });

// The lines of this file a wait was called from, nearest first: the frames past callers() and
// until() themselves. Taken before the wait's first await, so the stack is still the caller's.
const HERE = fileURLToPath(import.meta.url);
const callers = () => (new Error().stack || '').split('\n').filter((l) => l.includes(HERE))
  .map((l) => (l.match(/:(\d+):\d+\)?$/) || [])[1]).filter(Boolean).slice(2, 4);
// `what` names the wait for a red row (is, above); without it the condition's own source does.
const until = async (cond, ms = 15000, step = 100, what = '') => {
  const at = callers();
  const t0 = Date.now();
  let v = await cond();
  while (!v && Date.now() - t0 < ms) { await sleep(step); v = await cond(); }
  if (!v) waited.push(`the wait at line ${at.join(' from ')} ran out in ${ms / 1000} s: ${what || String(cond).replace(/\s+/g, ' ').slice(0, 160)}`);
  return v;
};
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

let vite = true;
try { await import('vite'); } catch { vite = false; }
if (!vite) { skip('Connect a phone through the relay, in a browser', 'vite is not installed'); await done(0); }
if (!fs.existsSync(path.join(ROOT, 'web', 'phone.css'))) {
  is('the phone client is built (the app and the frame are both it)', 'web/phone.css', 'missing: run pnpm run build');
  await done(1);
}
let jsQR;
try { jsQR = createRequire(import.meta.url)('jsqr'); } catch {
  is('the QR\'s independent decoder is installed', 'jsqr', 'missing: pnpm install');
  await done(1);
}
// rows of booleans (true = dark), with the quiet zone the SVG already draws
function decode(m) {
  const s = 4, n = m.length * s, px = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = m[Math.floor(y / s)][Math.floor(x / s)] ? 0 : 255;
    px.set([v, v, v, 255], (y * n + x) * 4);
  }
  return jsQR(px, n, n)?.data ?? null;
}

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-app-'));
// RELAY_APP_KEEP=1 keeps it, with the relay's and the machine's logs, for a run that needs reading.
if (process.env.RELAY_APP_KEEP) process.stderr.write(`keeping ${D}\n`);
else cleanups.push(() => rmDir(D));

// A process of this check's own, stopped by the pid it was given and by nothing broader.
function own(args, env, log) {
  const out = fs.openSync(log, 'w');
  const p = spawn(process.execPath, args, { env, stdio: ['ignore', out, out] });
  cleanups.push(() => new Promise((res) => {
    if (p.exitCode !== null || p.signalCode) return res();
    p.once('exit', res);
    p.kill('SIGTERM');
    setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 8000).unref();
  }));
  return p;
}
const clean = (e) => { for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE', 'CLAUDE_CONFIG_DIR']) delete e[k]; return e; };

// ── the relay, a process of its own ───────────────────────────────────────────────────────
const RELAY_DATA = path.join(D, 'relay-data');
const RPORT = await freePort();
const RELAY_URL = `http://127.0.0.1:${RPORT}/relay`;
const relayEnv = clean({ ...process.env });
for (const k of Object.keys(relayEnv)) if (k.startsWith('GFR_')) delete relayEnv[k];
own([path.join(ROOT, 'ee', 'relay', 'server.mjs'), '--url', RELAY_URL, '--data', RELAY_DATA, '--port', String(RPORT),
     '--bind', '127.0.0.1', '--limits', '{"dbPoll":50}'], relayEnv, path.join(D, 'relay.log'));
const relayUp = await until(() => { try { return fs.readFileSync(path.join(D, 'relay.log'), 'utf8').includes('relay: '); } catch { return false; } });
if (!relayUp) { is('the relay started', 'relay: …', fs.readFileSync(path.join(D, 'relay.log'), 'utf8').slice(0, 300)); await done(1); }
const { run: admin } = await import('../../ee/relay/admin.mjs');

// ── the site, built as it ships ───────────────────────────────────────────────────────────
const { buildRelay } = await import('../../scripts/build-relay.mjs');
const SITE_DIR = path.join(D, 'site');
await buildRelay({ out: SITE_DIR, origins: `ws://127.0.0.1:${RPORT}`, loopback: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json',
                '.png': 'image/png', '.woff2': 'font/woff2' };
const site = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  const p = path.join(SITE_DIR, rel === '/' ? 'index.html' : rel.replace(/^\/+/, ''));
  if (!path.resolve(p).startsWith(SITE_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
cleanups.push(() => new Promise((r) => { site.closeAllConnections?.(); site.close(() => r()); }));
const SITE = `http://localhost:${site.address().port}`;
// What relay-admin prints for this machine, and the one line of it that is the join code.
const invite = () => {
  const out = [];
  admin(['--data', RELAY_DATA, 'invite', '--label', 'acme-api', '--url', RELAY_URL, '--client', SITE], { env: {}, out: (s) => out.push(s) });
  return out.map((l) => l.trim()).find((l) => /^eyJ[A-Za-z0-9_-]{100,}$/.test(l)) || '';
};

// ── the computer: one fleet-serve, not on a relay ─────────────────────────────────────────
const TAILHOST = 'box.example.ts.net', TAILORIGIN = `https://${TAILHOST}`;
const M = path.join(D, 'acme-api');
fs.mkdirSync(path.join(M, 'bin'), { recursive: true });
fs.writeFileSync(path.join(M, 'bin', 'tailscale'), `#!/bin/sh\necho '{"Web":{"${TAILHOST}:443":{}}}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(M, 'bin', 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = clean({ ...process.env, HOME: path.join(M, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(M, 'serve.json'),
  GHOSTFLEET_SERVE_AUDIT: path.join(M, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
  SHELL: '/bin/sh', ENV: '', PS1: '$ ', GHOSTFLEET_SERVE_RETRY_MS: '100', TMUX_TMPDIR: path.join(D, 't'),
  PATH: `${path.join(M, 'bin')}${path.delimiter}${process.env.PATH}` });
fs.mkdirSync(env.TMUX_TMPDIR, { recursive: true });
// Every tmux server the daemon started lives under this run's TMUX_TMPDIR, and is ended by its name
// there: never a pattern, which would reach another run's.
cleanups.push(() => {
  let dirs = [];
  try { dirs = fs.readdirSync(env.TMUX_TMPDIR).filter((d) => d.startsWith('tmux-')); } catch {}
  for (const d of dirs) for (const name of fs.readdirSync(path.join(env.TMUX_TMPDIR, d)))
    try { execFileSync('tmux', ['-L', name, 'kill-server'], { env, stdio: 'ignore', timeout: 5000 }); } catch {}
});
fs.mkdirSync(path.join(env.HOME, '.config', 'ghostfleet'), { recursive: true });
fs.writeFileSync(path.join(env.HOME, '.config', 'ghostfleet', 'ui-mode'), 'ghostfleet\n');
fs.writeFileSync(path.join(env.HOME, '.config', 'ghostfleet', 'local-trust'), 'on\n');
const SERVE = path.join(ROOT, 'bin', 'fleet-serve.mjs');
const cli = (...args) => new Promise((res) => execFile(process.execPath, [SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
const PORT = await freePort();
// On ::1, as a tailnet's daemon behind Serve is on loopback: the app is then the second listener,
// localhost's own, on 127.0.0.1 (fleet-serve.mjs localPlan).
const init = await cli('init', '--bind', '::1', '--port', String(PORT), '--rp-id', TAILHOST, '--origin', TAILORIGIN);
if (init.code) { is('the machine was set up', 0, init.err.slice(0, 300)); await done(1); }
own([SERVE], env, path.join(M, 'serve.log'));
const LORIGIN = `http://localhost:${PORT}`;
const healthy = await until(() => fetch(`http://[::1]:${PORT}/healthz`).then((r) => r.ok, () => false), 20000, 200);
if (!healthy) { is('the machine\'s daemon started', 'up', fs.readFileSync(path.join(M, 'serve.log'), 'utf8').slice(-300)); await done(1); }
const CONF = env.GHOSTFLEET_SERVE_CONFIG;
// The suite's limits (run.sh lh_init): a page loaded a dozen times polls past the default's. And the
// page this check serves, which is not the official one: this machine lists it, as an owner who
// serves their own does (docs/relay.md §9), or the app would refuse every code relay-admin prints here.
fs.writeFileSync(CONF, JSON.stringify({ ...readJson(CONF), rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 },
                                        relay_client_origins: [SITE] }, null, 2));
const named = { rp_id: readJson(CONF).rp_id, origins: readJson(CONF).origins };
// No tailnet: a localhost-only server, which has no name a phone can open (pair-qr-check.mjs).
const tailnet = (on) => fs.writeFileSync(CONF, JSON.stringify({ ...readJson(CONF), ...(on ? named : { rp_id: 'localhost', origins: [LORIGIN] }) }, null, 2));
const RJ = path.join(M, 'relay', 'relay.json');
const audit = (verb) => { try { return fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.verb === verb); } catch { return []; } };

const shot = async (b, name) => {
  if (!SHOTS) return;
  await sleep(400);                                              // the sheet's slide
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};

// ── the computer's app ────────────────────────────────────────────────────────────────────
let A;
try {
  A = await launch({ width: 390, height: 844, scale: 2, mobile: false, args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { skip('Connect a phone through the relay, in a browser', 'no chrome'); await done(0); }
  throw e;
}
cleanups.push(() => A.close());
const app = async (lang, w) => {
  await A.call('Emulation.setDeviceMetricsOverride', w === 390 ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: false }
    : { width: w, height: w === 834 ? 1112 : 800, deviceScaleFactor: 1, mobile: false });
  await A.call('Page.navigate', { url: 'about:blank' });
  await A.call('Page.navigate', { url: `${LORIGIN}/` });
  await until(() => A.evaluate(() => document.readyState === 'complete'), 10000);
  // A device that has been offered the sign-in to Claude already, as it is once per device.
  await A.evaluate((l) => { localStorage.setItem('gfw.lang', l); localStorage.setItem('gf.claudeSignin.offered', '1'); }, lang);
  await A.call('Page.navigate', { url: 'about:blank' });       // from the same page a # is no reload
  await A.call('Page.navigate', { url: `${LORIGIN}/#/settings` });
  const ok = await until(() => A.evaluate((l) => [...document.querySelectorAll('button')].some((e) => e.textContent.trim() === l), WORDS[lang]['pair.title']));
  // The section reads what this computer is on when it is drawn; the tap that raises the sheet is
  // the person's, and comes after that.
  await sleep(900);
  return ok;
};
const sections = (W) => A.evaluate((names) => names.map((n) => [...document.querySelectorAll('.settings-body > section.panel')]
  .find((p) => p.querySelector('h2')?.textContent.trim() === n)?.textContent || '(no section)'), [W['connect.title'], W['pair.section']]);
const sheet = () => A.evaluate(() => {
  const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.querySelector('.pair-body, .pair-join'));
  if (!d) return null;
  const q = (s) => d.querySelector(s);
  return {
    text: (d.textContent || '').replace(/\s+/g, ' ').trim(),
    scan: q('.pair-body > p')?.textContent || '',
    qr: !!q('.pair-qr'), code: !!q('.pair-words:not(.pair-gone) .pair-code'),
    left: q('.pair-words:not(.pair-gone) .pair-left')?.textContent || '',
    ours: q('.pair-ours')?.textContent || '', fix: q('.pair-fix')?.textContent || '',
    boxed: q('.pair-over .btn')?.textContent.trim() || '',
    also: [...d.querySelectorAll('.pair-body .row .btn.ghost')].map((x) => x.textContent.trim()).join(', '),
    over: (q('.pair-over')?.textContent || '').trim(),
    links: [...d.querySelectorAll('.link-btn')].map((x) => x.textContent.trim()),
    lead: q('.pair-body .row .btn.primary')?.textContent.trim() || '',
    missing: q('.pair-missing')?.textContent || '',
    field: !!q('.pair-join textarea'), label: q('.pair-join .field > span')?.textContent || '',
    go: q('.pair-join button[type=submit]')?.textContent.trim() || '',
    err: q('.pair-join .err')?.textContent || '',
    cmd: q('.pair-cmd')?.textContent || '',
    others: document.querySelectorAll('[role=dialog]').length - 1,
  };
});
const tap = (label) => A.evaluate((l) => {
  const x = [...document.querySelectorAll('[role=dialog] button')].find((e) => e.textContent.trim() === l)
    || [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === l);
  if (!x || x.disabled) return false;
  x.click(); return true;
}, label);
const raise = (lang) => tap(WORDS[lang]['pair.title']);
const close = async () => { await A.evaluate(() => document.querySelector('[role=dialog] .x')?.click()); await until(async () => !(await sheet()), 3000); };
// As a paste arrives: the field takes the whole text at once, replacing what it held.
const paste = async (text) => {
  await A.evaluate(() => { const t = document.querySelector('[role=dialog] .pair-join textarea'); t.focus(); t.select(); });
  await A.call('Input.insertText', { text });
};
const drawn = async () => {
  const s = await A.evaluate(() => {
    const v = document.querySelector('[role=dialog] .pair-qr');
    return v && { d: v.querySelector('path').getAttribute('d'), n: Number(v.getAttribute('viewBox').split(' ')[2]) };
  });
  if (!s) return null;
  const m = Array.from({ length: s.n }, () => new Array(s.n).fill(false));
  for (const [, x, y] of s.d.matchAll(/M(\d+) (\d+)/g)) m[y][x] = true;
  return decode(m);
};
const sheetWith = (pick, ms = 15000) => until(async () => { const s = await sheet(); return s && pick(s) ? s : null; }, ms);
const said = async () => JSON.stringify(await sheet());

// ── an iPhone: a browser of one language, holding a page of the other ─────────────────────
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
async function phone(browserLang, pageLang) {
  const b = await launch({ width: 390, height: 844, scale: 2, mobile: true,
    args: ['--host-resolver-rules=MAP localhost 127.0.0.1', `--accept-lang=${browserLang}`] });
  cleanups.push(() => b.close());
  await b.call('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', acceptLanguage: pageLang });
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await b.call('WebAuthn.enable', { enableUI: false });
  await b.call('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  // The installed app: a link it opens pairs, where a Safari tab would only say to install it.
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source:
    "if (window.top === window) Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });" });
  // The frame's own world: Chrome runs a sandboxed frame in a process of its own, handed over by
  // auto-attach; an in-process one is a context of the page instead (relay-boot-check.mjs, same).
  const frames = [], ctxs = new Map();
  b.onEvent((m, p) => {
    if (m === 'Target.attachedToTarget' && p.targetInfo?.type === 'iframe') {
      frames.push({ sid: p.sessionId, s: b.session(p.sessionId) });
      b.session(p.sessionId).call('Runtime.runIfWaitingForDebugger').catch(() => {});
    } else if (m === 'Target.detachedFromTarget') {
      const i = frames.findIndex((f) => f.sid === p.sessionId);
      if (i >= 0) frames.splice(i, 1);
    } else if (m === 'Runtime.executionContextCreated') ctxs.set(p.context.id, p.context);
    else if (m === 'Runtime.executionContextDestroyed') ctxs.delete(p.executionContextId);
    else if (m === 'Runtime.executionContextsCleared') ctxs.clear();
  });
  await b.call('Runtime.enable');
  await b.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const frameEval = async (fn, ...args) => {
    const expression = `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    let r;
    try {
      if (frames.length) r = await frames[frames.length - 1].s.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      else {
        const { frameTree } = await b.call('Page.getFrameTree');
        const child = (frameTree.childFrames || [])[0]?.frame;
        const ctx = child && [...ctxs.values()].find((c) => c.auxData?.frameId === child.id && c.auxData?.isDefault);
        if (!ctx) return null;
        r = await b.call('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true });
      }
    } catch { return null; }
    return r?.exceptionDetails ? null : r?.result?.value;
  };
  const page = () => b.evaluate(() => ({
    // The list's rows, and only theirs: a machine's own screen carries data-machine too, with its
    // name in a <b> in the bar, so `[data-machine] b` counted one machine while no list was drawn.
    machines: [...document.querySelectorAll('.relay-machines [data-machine] b')].map((x) => x.textContent),
    buttons: [...document.querySelectorAll('button')].map((x) => x.textContent.trim()),
    frame: !!document.querySelector('iframe.relay-frame'),
    fail: document.querySelector('[role=dialog][data-fail]')?.dataset.fail || '',
    text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
  }));
  const click = (label) => b.evaluate((l) => {
    const x = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === l);
    if (!x || x.disabled) return false;
    x.click(); return true;
  }, label);
  const W = TABLES[pageLang.slice(0, 2)].W;
  // The scan: a cold load of what the QR held, as a camera opening it is.
  const scan = async (link) => {
    await b.call('Page.navigate', { url: 'about:blank' });
    await b.call('Page.navigate', { url: link });
    return until(async () => {
      const p = await page();
      if (p.buttons.includes(W.makePasskey('acme-api'))) await click(W.makePasskey('acme-api'));
      return p.machines.includes('acme-api') ? p : (p.fail ? p : null);
    }, 25000, 200);
  };
  // A row is pressed on the LIST, which is drawn after a read of IndexedDB (app.js home) that
  // ‹ back starts. Until it lands the screen is still the machine's own, whose shell carries the
  // same data-machine: pressing that opened nothing and the language read timed out to null. So the
  // list's row is waited for, and pressed once it is there.
  const open = async (id) => {
    await until(() => b.evaluate((i) => {
      const x = document.querySelector(`.relay-machines [data-machine="${i}"]`);
      if (!x) return false;
      x.click(); return true;
    }, id), 10000, 50, 'the list\'s row for the machine, to open it');
    await until(async () => (await page()).frame, 15000);
    // The client's language, once it is IN. Its first paint is its own lock card, up until the first
    // read it makes is answered (web/src/phone.jsx Root, passkey.js resume), and that card has
    // buttons too: waiting for a button alone returned on it whenever the machine was slow to answer,
    // and the lock row below then read a card that no lock had raised and that was about to go.
    return until(() => frameEval(() => (document.querySelector('button') && !document.querySelector('.auth-card') ? document.documentElement.lang : null)),
      40000, 200, 'the client past the lock card it boots on');
  };
  const back = async () => { await click(`‹ ${W.back}`); await until(async () => { const p = await page(); return !p.frame && p.machines.length > 0; }, 8000, 100, 'the list, after back'); };
  return { b, page, scan, open, back, frameEval, W };
}

try {
  // ── the switch on: the tap joins our relay by itself, and its QR is what the sheet opens on ──
  const set = (more) => fs.writeFileSync(CONF, JSON.stringify({ ...readJson(CONF), ...more }, null, 2));
  const signup = (...a) => admin(['--data', RELAY_DATA, 'signup', ...a], { env: {}, out: () => {} });
  const ways = [['en', 390], ['es', 390], ['en', 834], ['es', 834], ['en', 1280], ['es', 1280]];
  const enrolled = () => Object.entries(readJson(path.join(RELAY_DATA, 'relay.json'))?.machines || {});
  set({ relay_self: RELAY_URL });
  await sleep(300);
  await app('en', 390);
  is('BY ITSELF: a computer that has only drawn the section is on no relay: the tap joins, and nothing before it', 'false 0 0',
     `${fs.existsSync(RJ)} ${enrolled().length} ${audit('relay_join').length}`);
  // The relay has its door shut, as every relay has until relay-admin opens it.
  for (const tail of [true, false]) {
    tailnet(tail);
    for (const [lang, w] of tail ? ways : [['en', 390]]) {
      const W = WORDS[lang], at = `${lang} ${w}${tail ? '' : ', no tailnet'}`;
      await app(lang, w); await raise(lang);
      const f = await sheetWith((s) => s.missing === W['pair.itself.full'], 15000);
      is(`[${at}] no room: the sheet says so, Tailscale is what leads, a code somebody has can be given, and nothing is there to scan`,
         `${W['pair.viaTailnet']} | ${W['pair.itself.code']} | no line about scanning | on no relay`,
         f ? `${f.lead} | ${f.also} | ${f.text.includes(W['pair.itself.scan']) ? f.text : 'no line about scanning'} | ${fs.existsSync(RJ) ? 'joined' : 'on no relay'}` : await said());
      await shot(A, `self-01-full-${lang}-${w}${tail ? '' : '-no-tailnet'}`);
      if (w === 390 && lang === 'en') {
        await tap(W['pair.itself.code']);
        is(`[${at}] ...the code's field`, W['pair.join.label'], (await sheetWith((s) => s.field, 5000))?.label ?? await said());
        await close(); await app(lang, w); await raise(lang); await sheetWith((s) => s.missing === W['pair.itself.full']);
        await tap(W['pair.viaTailnet']);
        const t = await sheetWith((s) => (tail ? s.qr : s.missing === W['pair.missing.name']), 8000);
        is(`[${at}] ...and the tailnet's own sheet, with the way back`, W['pair.anywhere'], t ? (tail ? t.links.join() : t.lead) : await said());
      }
      await close();
    }
  }
  tailnet(true);
  // A relay that is not there, and then the door open.
  set({ relay_self: `http://127.0.0.1:${await freePort()}/relay` });
  await sleep(300);
  await app('en', 390); await raise('en');
  const none = await sheetWith((s) => s.over.includes(en['pair.join.err.offline']), 15000);
  is('BY ITSELF: a relay that does not answer says to check the internet and try again, with the tailnet under it',
     `${en['pair.retry']} | ${en['pair.viaTailnet']}`, none ? `${none.boxed} | ${none.links.join(' | ').replace(`${en['pair.itself.sees']} | `, '')}` : await said());
  await shot(A, 'self-02-offline-en-390');
  await close();
  set({ relay_self: RELAY_URL });
  signup('open');
  await sleep(300);
  let own1 = null;
  for (const [lang, w] of ways) {
    const W = WORDS[lang], at = `${lang} ${w}`;
    await app(lang, w); await raise(lang);
    const q = await sheetWith((s) => s.qr, 20000);
    is(`[${at}] by itself: one tap, and the sheet has the relay's QR, whose server it is, and Tailscale as a link under it`,
       [W['pair.itself.scan'], `${W['pair.itself.how']} ${W['pair.itself.sees']}`, `${W['pair.itself.sees']}, ${W['pair.viaTailnet']}`, 'no typed code'].join(' | '),
       q ? [q.scan, q.ours, q.links.join(', '), q.code ? 'a typed code' : 'no typed code'].join(' | ') : await said());
    await shot(A, `self-03-qr-${lang}-${w}`);
    own1 ||= readJson(RJ)?.machine;
    await tap(W['pair.itself.sees']);
    const s = await sheetWith((x) => x.fix, 5000);
    is(`[${at}] ...and what that server sees, in a sheet of its own`, W['pair.itself.seesText'], s?.fix ?? await said());
    await shot(A, `self-04-sees-${lang}-${w}`);
    await app(lang, w);
  }
  is('BY ITSELF: six taps are one join, under an id of its own key', `1 ${own1} true`, `${enrolled().length} ${enrolled()[0]?.[0]} ${readJson(RJ)?.self}`);
  is('...audited as this computer\'s own, on local trust', 'ran local', audit('relay_join').map((r) => `${r.result} ${r.confirmed}`).pop());
  await raise('es');
  const q0 = await sheetWith((s) => s.qr, 20000), link0 = q0 && await drawn();
  await until(() => readJson(path.join(M, 'relay', 'status.json'))?.state === 'up', 20000, 200);
  const p0 = await phone('en-US', 'en-US'), named0 = new URLSearchParams((link0 || '#').split('#')[1]).get('n');
  // The name it goes by is in the QR and nowhere else, so the phone's page is asked for that one.
  const in0 = await (async () => {
    await p0.b.call('Page.navigate', { url: link0 || 'about:blank' });
    return until(async () => {
      const p = await p0.page(), b = p.buttons.find((x) => x === p0.W.makePasskey(named0));
      if (b) await p0.b.evaluate((l) => [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === l)?.click(), b);
      return p.machines.length ? p : p.fail ? p : null;
    }, 25000, 200);
  })();
  is('...a phone pairs from that QR', JSON.stringify([named0]), JSON.stringify(in0?.machines || in0));
  is('...the relay wrote that a phone uses it, so its place is kept', true, !!(await until(() => enrolled()[0]?.[1].phone, 5000)));
  const kept = fs.readdirSync(RELAY_DATA, { recursive: true }).map((f) => path.join(RELAY_DATA, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('');
  is('...and the computer\'s name is in none of the relay\'s files', 'a name, not there', `${named0 ? 'a name' : 'no name'}, ${kept.includes(named0) ? 'there' : 'not there'}`);
  await close();
  const bye = await cli('relay', 'leave');
  is('...and it can leave: on no relay, and the relay holds nothing of it', '0 false 0', `${bye.code} ${fs.existsSync(RJ)} ${enrolled().length}`);
  signup('close');
  // From here on the switch is off: by leaving it as it ships, or said, once it ships on.
  { const { relay_self: _, ...rest } = readJson(CONF); fs.writeFileSync(CONF, JSON.stringify(RELAY_BY_ITSELF ? { ...rest, relay_self: false } : rest, null, 2)); }
  await until(() => readJson(path.join(M, 'relay', 'status.json'))?.state !== 'up', 5000);
  await app('en', 390);
  is('THE SWITCH OFF: what the sheet reads says nothing of joining by itself', '["joined","name","ok","tailnet","used","window"]',
     await A.evaluate(async () => { const api = await import('/api.js'); return JSON.stringify(Object.keys(await api.relayPairState()).sort()); }));

  // ── not on a relay, with a tailnet: the tailnet's QR as before, the other way under it ──
  await app('en', 390);
  await raise('en');
  const t0 = await sheetWith((s) => s.qr);
  is('not on a relay: the sheet opens on the tailnet\'s QR and its typed code, as it did', true, !!t0?.code || await said());
  is('...and offers to use it from anywhere, as words under the code', JSON.stringify([en['pair.anywhere']]), JSON.stringify(t0?.links));
  is('...with nothing else raised over it', 0, t0?.others);
  await shot(A, 'app-01-tailnet-offer-en-390');
  await close();
  // The camera opens the link in the browser, whose page spends the one use: a phone with the app
  // scans it there, and is told so before it scans.
  is('[en 390] the line above the tailnet\'s QR names the app first, then the camera', en['pair.scanApp'], t0?.scan);
  for (const [lang, w] of [['es', 390], ['en', 1280], ['es', 1280]]) {
    await app(lang, w);
    await raise(lang);
    is(`[${lang} ${w}] the line above the tailnet\'s QR names the app first, then the camera`, WORDS[lang]['pair.scanApp'], (await sheetWith((s) => s.qr))?.scan ?? await said());
    await shot(A, `app-01-tailnet-offer-${lang}-${w}`);
    await close();
  }

  // ── no tailnet: the sheet says so, and the other way in is its button ──────────────────
  tailnet(false);
  for (const [lang, w] of [['en', 390], ['es', 390], ['en', 1280], ['es', 1280]]) {
    const W = WORDS[lang], at = `${lang} ${w}`;
    is(`[${at}] Settings offers Connect a phone`, true, !!(await app(lang, w)));
    // On the computer itself both sections are the working ones, never the line a phone on the relay
    // reads in their place (relay-boot-check.mjs has that side).
    await until(async () => (await sections(W))[0].includes(W['connect.noClients']), 5000);
    is(`[${at}] ...and Connected apps and Phones are the working sections, not the line that sends a phone here`,
       `${W['connect.title']}: its list | ${W['pair.section']}: its button`,
       await sections(W).then(([c, p]) => `${W['connect.title']}: ${c.includes(W['connect.noClients']) && !c.includes(W['connect.onComputer']) ? 'its list' : c} | ${
         W['pair.section']}: ${p.includes(W['pair.title']) && !p.includes(W['pair.onComputer']) ? 'its button' : p}`));
    await raise(lang);
    const m = await sheetWith((s) => s.missing);
    is(`[${at}] no tailnet and no relay: the sheet says what is missing`, W['pair.missing.name'], m?.missing ?? await said());
    is(`[${at}] ...and "Use it from anywhere" is the button that leads`, W['pair.anywhere'], m?.lead);
    await shot(A, `app-02-offer-${lang}-${w}`);
    await tap(W['pair.anywhere']);
    const f = await sheetWith((s) => s.field, 5000);
    is(`[${at}] it opens a field for the code, in the same sheet, and nothing else is asked`, `${W['pair.join.label']} | ${W['pair.join.go']}`,
       f ? `${f.label} | ${f.go}` : await said());
    is(`[${at}] ...with nothing on it a person would have to know: no relay, invite, token, server or command`, '',
       ((f?.text || '').match(/\b(relay|invite|token|WSL|server|servidor|fleet-serve|relay-admin)\b/gi) || []).join(','));
    await shot(A, `app-03-join-field-${lang}-${w}`);
    const asked = audit('relay_join').length;
    await paste('eyJ2IjoxLCJyIjoiaHR0cDovLzEyNy4wLjAuMTo');
    await tap(W['pair.join.go']);
    const bad = await sheetWith((s) => s.err, 5000);
    is(`[${at}] a code cut short is refused in plain words that say what to do`, W['pair.join.err.bad'], bad?.err ?? await said());
    is(`[${at}] ...before anything is asked of the computer or of a passkey`, asked, audit('relay_join').length);
    await shot(A, `app-04-bad-code-${lang}-${w}`);
    await close();
  }

  // ── the relay's own refusals, worded ────────────────────────────────────────────────────
  await app('en', 390);
  await raise('en');
  await sheetWith((s) => s.missing);
  await tap(en['pair.anywhere']);
  await sheetWith((s) => s.field, 5000);
  // Well formed, so it reaches the relay, which never made that invite.
  await paste(joinCode({ url: RELAY_URL, invite: 'n0t-an-1nvite-0f-th1s-relay', client: SITE }));
  await tap(en['pair.join.go']);
  const used = await sheetWith((s) => s.err, 20000);
  is('a code the relay will not take: ask for a new one', en['pair.join.err.used'], used?.err ?? await said());
  is('...and the computer audits the join that failed, on local trust', 'failed local',
     audit('relay_join').map((r) => `${r.result} ${r.confirmed}`).pop());
  const dead = await freePort();
  await paste(joinCode({ url: `http://127.0.0.1:${dead}/relay`, invite: 'n0t-an-1nvite-0f-th1s-relay', client: SITE }));
  await tap(en['pair.join.go']);
  const off = await sheetWith((s) => s.err === en['pair.join.err.offline'], 20000);
  is('a relay that cannot be reached: check this computer\'s internet', en['pair.join.err.offline'], off?.err ?? await said());
  is('...and the computer is on no relay after either', false, fs.existsSync(RJ));

  // ── the code relay-admin printed: joined, and the relay's QR in the same sheet ─────────
  const code = invite();
  is('relay-admin prints a join code with the invite', true, !!code);

  // The same invite in a code naming a page this machine does not list. That page would be what
  // every phone paired from here opens, with its key, so the app refuses it before the relay is
  // asked: if it had been, the invite would be spent, and the join just below would fail.
  const THEIRS = 'https://pages.example';
  const theirs = joinCode({ ...parseJoinCode(code), client: THEIRS });
  const audits = audit('relay_join').length;
  await paste(theirs);
  await tap(en['pair.join.go']);
  const els = await sheetWith((s) => s.err === en['pair.join.err.elsewhere'], 20000);
  is('a code naming a page this computer does not list is refused: ask for a new one', en['pair.join.err.elsewhere'], els?.err ?? await said());
  await shot(A, 'app-08-elsewhere-en-390');
  const ref = audit('relay_join').slice(audits);
  is('...audited as refused, naming that page', `1 | refused ${THEIRS} local | yes`,
     `${ref.length} | ${ref.map((r) => `${r.result} ${r.subject} ${r.confirmed}`).join(', ')} | ${ref.every((r) => r.output.includes(THEIRS)) ? 'yes' : 'no'}`);
  is('...and the computer is on no relay', false, fs.existsSync(RJ));

  // As it arrives from a chat: wrapped, with a newline after it.
  await paste(`${code.match(/.{1,64}/g).join('\n')}\n`);
  await tap(en['pair.join.go']);
  const q1 = await sheetWith((s) => s.qr, 25000);
  is('the pasted code joins, and the same sheet draws the relay\'s QR', true, !!q1 || await said());
  is('...with the invite the refused code carried: the relay never heard of that one', 'acme-api', q1 ? readJson(RJ)?.label : await said());
  is('...with five minutes on it, good once', true, /^[45]:\d\d left · works once$/.test(q1?.left || '') || q1?.left || '');
  is('...and no code to type under it: the relay\'s is in the QR alone', false, !!q1?.code);
  is('...and the camera is what reads it: the app does not take the relay\'s link', en['pair.scan'], q1?.scan);
  is('...and no tailnet to offer beside it, since there is none', '[]', JSON.stringify(q1?.links));
  const link1 = await drawn();
  is('...which reads back as a pairing link to the page the join code named', true,
     (!!link1 && link1.startsWith(`${SITE}/#`) && /[#&]pair=/.test(link1)) || link1);
  is('the join is audited as the app\'s, on local trust', 'ran local', audit('relay_join').map((r) => `${r.result} ${r.confirmed}`).pop());
  is('...and the computer is on the relay, named as its invite said', 'acme-api', readJson(RJ)?.label);
  await shot(A, 'app-05-relay-qr-en-390');
  const linked = await until(() => readJson(path.join(M, 'relay', 'status.json'))?.state === 'up', 20000, 200);
  is('...and keeps a link to it', true, !!linked);
  const machine = readJson(RJ)?.machine;

  // ── a phone pairs from what the QR held ─────────────────────────────────────────────────
  // English browser, Spanish page.
  const p1 = await phone('en-US', 'es-MX');
  const paired = await p1.scan(link1);
  is('a phone opening that QR pairs with this computer, through the relay', JSON.stringify(['acme-api']), JSON.stringify(paired?.machines || paired));
  is('...and the computer holds one device for it', 1, (readJson(RJ)?.devices || []).filter((d) => !d.pending).length);
  const told = await sheetWith((s) => s.over.includes(en['pair.used']), 15000);
  is('the app\'s sheet says a phone connected with its code', true, !!told || await said());
  await shot(A, 'app-06-used-en-390');
  await shot(p1.b, 'phone-01-paired-es');

  // ── the client in the phone's frame speaks the phone's language ────────────────────────
  is('a Spanish page in an English browser: the client in its frame is Spanish', 'es', await p1.open(machine));
  await p1.frameEval(() => { window.gfBridge.post({ t: 'lock', id: 'l1' }); return true; });
  // The button and the name are read off ONE card, in one evaluate. They were two, and a card that
  // went between them read as a card naming no machine: "Desbloquear con | " on a slow runner, with
  // the name on every card that was drawn. So a red here says which it was: no card at all, or a
  // card with no name on it, and then what the frame was told at boot (loader.js mount).
  const lock = await until(() => p1.frameEval(() => {
    const c = document.querySelector('.auth-card');
    const u = [...(c?.querySelectorAll('button') || [])].map((x) => (x.textContent.trim().match(/^(Unlock with|Desbloquear con) /) || [])[1]).find(Boolean);
    return u ? { unlock: u, name: c.querySelector('.gate-origin')?.textContent || '', boot: window.gfBridge?.boot?.machine?.name || '' } : null;
  }), 15000, 100, 'the lock card, once the machine refuses the session the page dropped');
  is('...its lock card too, naming the machine', 'Desbloquear con | acme-api',
     lock ? `${lock.unlock} | ${lock.name || `(a card with no name on it; the frame was booted for ${JSON.stringify(lock.boot)})`}` : 'no lock card');
  await shot(p1.b, 'phone-02-lock-card-es');
  // A language set in this machine's settings, through the frame's storage: the page keeps it for
  // this machine (loader.js save) and hands it back at the next boot.
  await p1.frameEval(() => { localStorage.setItem('gfw.lang', 'en'); return true; });
  await sleep(700);
  await p1.back();
  is('a language this machine\'s settings set wins over the page\'s', 'en', await p1.open(machine));
  await shot(p1.b, 'phone-03-machine-setting-en');

  // ── on the relay, with the tailnet back: the relay first, the tailnet one tap away ─────
  tailnet(true);
  await close();
  // THE FIRST PHONE IS A PASSKEY SET UP HERE. This computer's app holds none of its own, so it opens
  // no window on local trust alone any more (fleet-serve windowGate): the sheet says where another
  // phone is connected from, in words, and draws no QR; the terminal's command is one tap away,
  // never in the sentence. Removed from the terminal, that phone leaves nothing set up here, and the
  // app opens the relay's QR again.
  await app('en', 390);
  await raise('en');
  const held = await sheetWith((s) => !!s.missing, 15000);
  await shot(A, 'app-09-enrolled-en-390');
  const how = held ? await tap(en['pair.doHow']) : false;
  const behind = how ? await until(async () => (await sheet())?.cmd, 5000) : '';
  is('with the first phone set up, this computer\'s app, holding no passkey of its own, draws no QR: it says where, and the terminal\'s command is behind a button',
     `${en['pair.enrolled']} | no command | no qr | fleet-serve relay pair`,
     held ? `${held.missing} | ${held.cmd || 'no command'} | ${held.qr ? 'a qr' : 'no qr'} | ${behind ? (await sheet())?.cmd : 'none behind it'}` : await said());
  await shot(A, 'app-10-enrolled-how-en-390');
  const first = readJson(RJ)?.devices?.[0]?.id || '';
  const gone = await cli('relay', 'revoke', first);
  is('...and once that phone is removed at the terminal, no passkey is set up here', '0 0',
     `${gone.code} ${(readJson(CONF)?.clients || []).filter((x) => !x.revoked && (x.creds || []).length).length}`);
  await close();
  for (const [lang, w] of [['es', 390], ['en', 1280], ['es', 1280], ['en', 390]]) {
    const W = WORDS[lang], at = `${lang} ${w}`;
    await app(lang, w);
    await raise(lang);
    const r = await sheetWith((s) => s.qr, 20000);
    is(`[${at}] on a relay: the sheet opens on the relay's QR`, 'relay qr, no typed code', r ? `relay qr, ${r.code ? 'a typed code' : 'no typed code'}` : await said());
    is(`[${at}] ...and the tailnet's is one tap away`, JSON.stringify([W['pair.viaTailnet']]), JSON.stringify(r?.links));
    await shot(A, `app-07-relay-qr-${lang}-${w}`);
    if (lang === 'en' && w === 390) break;
    await close();
  }
  await tap(en['pair.viaTailnet']);
  const t1 = await sheetWith((s) => s.qr && s.code, 15000);
  is('...which is the tailnet\'s QR, with its typed code', true, !!t1 || await said());
  is('...and from there, back to the relay is one tap too', JSON.stringify([en['pair.anywhere']]), JSON.stringify(t1?.links));
  await tap(en['pair.anywhere']);
  const r2 = await sheetWith((s) => s.qr && !s.code, 15000);
  is('...which draws a relay QR again', true, !!r2 || await said());
  const link2 = await drawn();
  if (!link2) throw new Error('no relay QR to scan the second time');

  // A Spanish browser, an English page.
  const p2 = await phone('es-MX', 'en-US');
  const paired2 = await p2.scan(link2);
  is('a second phone pairs from the newer QR', JSON.stringify(['acme-api']), JSON.stringify(paired2?.machines || paired2));
  is('an English page in a Spanish browser: the client in its frame is English', 'en', await p2.open(machine));
  await shot(p2.b, 'phone-04-client-en');
} catch (e) {
  is('the check ran to its end', 'no exception', String(e && e.stack || e).slice(0, 400));
}
await done(0);
