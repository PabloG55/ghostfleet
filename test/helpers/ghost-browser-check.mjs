#!/usr/bin/env node
// USE A BROWSER: a ghost's own browser (lib/ghost-browser.mjs) and its tool (mcp/ghost-browser.mjs),
// driven over stdio the way a session drives it, asking a stand-in server, on a stand-in web site
// (test/helpers/stub-portal.mjs), with a real headless Chrome or Chromium.
//
// What it holds: that the browser is found where it is and named in words where it is not; that it
// starts headless over a pipe and listens on no port; that its folder is the ghost's alone; that a
// press is asked before it is made, with what is really at the ref, and that a held one does
// nothing; that a password or a code is typed and never seen (not in a result, not in the tree, not
// in a picture, not in what is asked, not on stderr); that showing it to the owner keeps the ghost
// signed in and stops the ghost's tools; and that when the session ends nothing of it is left
// running, and no lock is left in its profile.
//
// The window the owner can be shown is proved with a STAND-IN LAUNCHER: a script named as the
// browser that records the arguments it was started with and then runs the real browser headless,
// and on a Mac a stand-in for `open` that does the same for the window's launch. A real window is
// never opened: this runs on machines people work on.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; a row
// named #NA is a question that does not arise on this machine, and #SKIP is one this machine cannot
// answer (no browser to run), with why.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as GB from '../../lib/ghost-browser.mjs';
import * as GS from '../../lib/ghost-state.mjs';
import { start as portal, reserveStubPorts } from './stub-portal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MCP = path.join(root, 'mcp/ghost-browser.mjs');
// Moves a press's moments where a loaded machine puts them, as the file it is given says (see it).
const PRESS_TIMING = path.join(root, 'test/helpers/press-timing.mjs');
// A unix socket's path has a length limit (104 bytes on a Mac), and a Mac's temp folder is long: the
// suite passes a short folder of its own.
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const made = fs.mkdtempSync(path.join(under, 'gb-'));
const tmp = fs.realpathSync(made);
// Every ghost's profile and control socket are under the state root (lib/ghost-state.mjs), which is
// the account's home's and nothing else's: this process and every tool it starts get the run's own
// HOME, so it is never the real one. It sits right in the folder the suite gave (<that folder>/h),
// because a control socket's path is the home plus 63 bytes and a Mac holds 103; spelled as given,
// not resolved, for the same reason (on a Mac /tmp is /private/tmp, 8 bytes more). The browser is
// still the one the account has: a Playwright cache, or a Mac's ~/Applications, under the real home
// is named outright.
const REAL_HOME = os.homedir();
const HOME = path.join(under === os.tmpdir() ? made : under, 'h');
fs.mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
await reserveStubPorts();
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const pw = [path.join(REAL_HOME, '.cache', 'ms-playwright'), path.join(REAL_HOME, 'Library', 'Caches', 'ms-playwright')].find(c => fs.existsSync(c));
  if (pw) process.env.PLAYWRIGHT_BROWSERS_PATH = pw;
}
if (!process.env.GHOSTFLEET_BROWSER && !GB.findBrowser().ok) { const f = GB.findBrowser({ home: REAL_HOME }); if (f.ok) process.env.GHOSTFLEET_BROWSER = f.path; }
// Spelled out here, not taken from the lib: the place the rows expect, whatever the lib says.
const ROOT_OF = path.join(HOME, '.local', 'share', 'ghostfleet', 'browsers');
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));
const skipRow = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const mode = (p) => { try { return (fs.statSync(p).mode & 0o777).toString(8); } catch { return 'missing'; } };
const there = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const MAC = process.platform === 'darwin';

// ── finding a browser, without one ──────────────────────────────────────────────────────────────
{
  const H = '/home/steady';
  const find = (platform, files, dirs = {}, env = {}, home = H) => GB.findBrowser({ env: { PATH: '/usr/local/bin:/usr/bin', ...env }, platform, home,
    exists: (p) => files.includes(p), list: (d) => { if (dirs[d]) return dirs[d]; throw new Error('ENOENT'); } });
  const PW = `${H}/.cache/ms-playwright`;
  const full = `${PW}/chromium-1223/chrome-linux/chrome`, shell = `${PW}/chromium_headless_shell-1223/chrome-linux/headless_shell`;
  let r = find('linux', [full, shell], { [PW]: ['chromium-1223', 'chromium_headless_shell-1223', 'ffmpeg-1011'] });
  is('a Linux box with only Playwright\'s browsers: its full Chromium is found, not the headless shell', [full, false], [r.path, r.shell]);
  r = find('linux', [shell], { [PW]: ['chromium_headless_shell-1223'] });
  is('… with only the headless shell, the shell is found, and said to be one', [shell, true], [r.path, r.shell]);
  r = find('linux', [`${PW}/chromium-1100/chrome-linux/chrome`, full], { [PW]: ['chromium-1100', 'chromium-1223'] });
  is('… with two revisions, the newer', full, r.path);
  r = find('linux', ['/usr/bin/chromium', full], { [PW]: ['chromium-1223'] });
  is('a system Chromium comes before Playwright\'s', '/usr/bin/chromium', r.path);
  r = find('linux', ['/usr/local/bin/chromium-browser']);
  is('… and one on PATH is found', '/usr/local/bin/chromium-browser', r.path);
  r = find('linux', ['/usr/bin/microsoft-edge']);
  is('… and so is Edge', '/usr/bin/microsoft-edge', r.path);
  const MH = '/Users/steady', MPW = `${MH}/Library/Caches/ms-playwright`;
  const mpw = `${MPW}/chromium-1223/chrome-mac/Chromium.app/Contents/MacOS/Chromium`;
  r = find('darwin', [mpw], { [MPW]: ['chromium-1223'] }, {}, MH);
  is('a Mac with only Playwright\'s Chromium: found, with the app it is inside', [mpw, `${MPW}/chromium-1223/chrome-mac/Chromium.app`], [r.path, r.app]);
  r = find('darwin', ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'], {}, {}, MH);
  is('a Mac\'s Google Chrome is found, with its app', '/Applications/Google Chrome.app', r.app);
  r = find('linux', []);
  is('a Linux box with none: not found, and the answer names what to install and installs nothing', [false, true, true, true],
     [r.ok, /apt install chromium/.test(r.text), /playwright install chromium/.test(r.text), /Nothing was installed/.test(r.text)]);
  r = find('darwin', [], {}, {}, MH);
  is('… and a Mac with none names Google Chrome', [false, true], [r.ok, /Install Google Chrome/.test(r.text)]);
  r = find('linux', ['/usr/bin/chromium'], {}, { GHOSTFLEET_BROWSER: '/opt/nowhere/chrome' });
  is('GHOSTFLEET_BROWSER naming nothing is an answer, not a hint: no other browser is run instead', [false, true],
     [r.ok, r.text.includes('/opt/nowhere/chrome')]);
  r = find('linux', ['/opt/acme/chrome'], {}, { GHOSTFLEET_BROWSER: '/opt/acme/chrome' });
  is('… and naming one that is there runs it', '/opt/acme/chrome', r.path);
  r = find('linux', ['/usr/local/bin/chromium-browser', '/usr/bin/chromium'], {}, { GHOSTFLEET_BROWSER_ROOT: '/r' });
  is('GHOSTFLEET_BROWSER_ROOT stands a folder in for the machine: nothing outside it is found, PATH included', false, r.ok);
  r = find('linux', ['/r/usr/bin/chromium'], {}, { GHOSTFLEET_BROWSER_ROOT: '/r' });
  is('… and what is inside it is', '/r/usr/bin/chromium', r.path);
}

// ── showing it, the command line, the profile ───────────────────────────────────────────────────
{
  const c = (o) => { const r = GB.canShowWindow(o); return r.ok ? 'ok' : r.why; };
  is('a window: on Linux with no display it cannot be shown, and says so', 'no-display', c({ platform: 'linux', env: {} }));
  is('… with DISPLAY or WAYLAND_DISPLAY it can', ['ok', 'ok'], [c({ platform: 'linux', env: { DISPLAY: ':0' } }), c({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } })]);
  is('… a headless shell can never be shown', 'headless-shell', c({ platform: 'linux', env: { DISPLAY: ':0' }, browser: { shell: true } }));
  is('… on a Mac, a browser inside an app can be', 'ok', c({ platform: 'darwin', env: {}, browser: { shell: false, app: '/Applications/Google Chrome.app' } }));

  const P = '/home/steady/.local/share/ghostfleet/browsers/0f3a9c1b2d4e5f60/profile';
  const h = GB.browserArgs({ profile: P, platform: 'linux' });
  is('headless over a pipe: --headless=new and --remote-debugging-pipe, and no port', [true, true, false],
     [h.includes('--headless=new'), h.includes('--remote-debugging-pipe'), h.some(a => a.startsWith('--remote-debugging-port'))]);
  is('… the ghost\'s own profile, no first run, no default-browser check, no sync, muted, 1280×900',
     [true, true, true, true, true, true], [`--user-data-dir=${P}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--mute-audio', '--window-size=1280,900'].map(a => h.includes(a)));
  is('… never the person\'s keyring or Keychain: basic on Linux, a mock Keychain on a Mac', [true, true],
     [h.includes('--password-store=basic'), GB.browserArgs({ profile: P, platform: 'darwin' }).includes('--use-mock-keychain')]);
  const v = GB.browserArgs({ profile: P, platform: 'linux', visible: true });
  is('shown: the same profile without --headless', [false, true], [v.some(a => a.startsWith('--headless')), v.includes(`--user-data-dir=${P}`)]);
  const mv = GB.browserArgs({ profile: P, platform: 'darwin', visible: true, pipe: false });
  is('… a Mac\'s window takes a port the system picks, not a pipe', [true, false], [mv.includes('--remote-debugging-port=0'), mv.includes('--remote-debugging-pipe')]);
  const px = (a) => [a.includes('--proxy-server=socks5://127.0.0.1:4321'), a.includes('--proxy-bypass-list=<-loopback>')];
  is('every connection goes through the proxy, loopback\'s too, headless and in a Mac\'s window; and WebRTC sends no UDP of its own',
     [[true, true], [true, true], 'disable_non_proxied_udp'], [px(GB.browserArgs({ profile: P, proxy: 4321 })), px(GB.browserArgs({ profile: P, platform: 'darwin', visible: true, pipe: false, proxy: 4321 })), GB.PREFS.webrtc?.ip_handling_policy]);
  is('… prompts answered no, nothing fetched in the background, no password leak check', [true, true, true],
     ['--deny-permission-prompts', '--disable-background-networking', '--disable-features=PasswordLeakDetection'].map(a => h.includes(a)));

  // The one path: a ghost's state folder is <root>/<16 hex of its slug and the time it was made>,
  // whoever asks. Here the engine's reading of a ghost's folder against the slug and time the server
  // keeps (lib/ghosts.mjs browserState is ST.stateDir of exactly those; ghost-view-check has the
  // server's own).
  const g = path.join(tmp, 'unit', 'steady-heron');
  fs.mkdirSync(path.join(g, '.browser', 'profile', 'Default'), { recursive: true });
  fs.writeFileSync(path.join(g, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug: 'steady-heron', created: 1700000000 }));
  const gs = GS.stateDirOf(g);
  is('a ghost\'s state folder: the root, then 16 hex of its slug and the time it was made, the same from its folder as from the server\'s two values',
     [true, true, true, false],
     [gs === GS.stateDir('steady-heron', 1700000000), path.dirname(gs) === ROOT_OF, /^[0-9a-f]{16}$/.test(path.basename(gs)), gs.startsWith(`${g}/`)]);
  const twin = GS.stateDir('steady-heron', 1700000001);
  is('… a ghost made again under the same name has another, and one whose metadata names another slug has none', [false, null],
     [twin === gs, (() => { const o = path.join(tmp, 'unit', 'amber-otter'); fs.mkdirSync(o, { recursive: true }); fs.writeFileSync(path.join(o, '.ghost.json'), JSON.stringify({ slug: 'steady-heron', created: 1700000000 })); return GS.stateDirOf(o); })()]);
  // A socket's path is held in 104 bytes on a Mac (108 on Linux), its NUL included: under a home of
  // 40 bytes, the longest a Mac account's usually is, with a slug longer than any name makes.
  const longHome = `/Users/${'a'.repeat(33)}`;
  const longSock = GS.SOCK_OF(GS.stateDir('a'.repeat(120), 4102444800000, { HOME: longHome }));
  is('the control socket\'s path fits a Mac\'s 103 bytes under a 40-byte home, whatever the slug', [40, true],
     [longHome.length, Buffer.byteLength(longSock) <= GS.SOCK_MOST('darwin')]);
  fs.writeFileSync(path.join(g, '.browser', 'profile', 'Default', 'Preferences'), JSON.stringify({ acme: { kept: 1 }, profile: { name: 'Steady Heron', password_manager_enabled: true } }));
  fs.chmodSync(path.join(g, '.browser'), 0o755);
  GB.prepareProfile(g);
  const gp = GS.PROFILE_OF(gs);
  const prefs = JSON.parse(read(path.join(gp, 'Default', 'Preferences')));
  is('the state folder is made 0700, and so is its profile', ['700', '700'], [mode(gs), mode(gp)]);
  is('a profile from before, in the ghost\'s own folder, is moved there: none is left in the ghost\'s folder, which is 0700', [false, '700'],
     [there(path.join(g, '.browser', 'profile')), mode(path.join(g, '.browser'))]);
  is('the profile is told: no password manager, no autofill, no session restore', [false, false, false, false, 5],
     [prefs.credentials_enable_service, prefs.profile.password_manager_enabled, prefs.autofill.enabled, prefs.autofill.profile_enabled, prefs.session.restore_on_startup]);
  is('… and keeps what else it had', [1, 'Steady Heron'], [prefs.acme?.kept, prefs.profile.name]);
  is('… nothing fetched ahead of a click, and a download would land in its own folder, never the owner\'s', [2, path.join(g, '.browser', 'downloads'), false],
     [prefs.net?.network_prediction_options, prefs.download?.default_directory, prefs.download?.prompt_for_download]);
  const l = path.join(tmp, 'unit', 'quiet-tern');
  fs.mkdirSync(l, { recursive: true });
  fs.writeFileSync(path.join(l, '.ghost.json'), JSON.stringify({ name: 'Quiet Tern', slug: 'quiet-tern', created: 1700000000 }));
  fs.symlinkSync(path.join(tmp, 'unit'), path.join(l, '.browser'));
  let threw = '';
  try { GB.prepareProfile(l); } catch (e) { threw = e.message; }
  is('a .browser that is a link is refused, not followed', true, /not a plain folder/.test(threw));

  const code = ['otp', 'totp', 'mfa_code', 'verificationCode', 'one-time-code', 'pin', '2fa', 'code'].map(n => GB.readsAsCode(n));
  is('a field named as a code is one (otp, totp, mfa_code, verificationCode, one-time-code, pin, 2fa, code)', code.map(() => true), code);
  const not = ['shipping', 'postcode', 'zip_code', 'promoCode', 'country_code', 'opinion', 'email'].map(n => GB.readsAsCode(n));
  is('… and one that only contains the letters, or is an address or a price, is not (shipping, postcode, zip_code, promoCode, country_code, opinion, email)', not.map(() => false), not);
  // What a page may load (refusalOf): the fleet's port is 8787 here, and any port for /api/.
  const ref = (u, part = false) => { const r = GB.refusalOf(u, [8787], part); return r ? r.why : 'ok'; };
  const schemes = ['file:///etc/hosts', 'chrome://settings', 'chrome-extension://abc/x.html', 'devtools://devtools/x', 'view-source:https://portal.example.com/', 'filesystem:https://portal.example.com/temporary/x', 'ftp://portal.example.com/x', 'javascript:alert(1)', 'not an address'];
  is('every scheme but http, https, data and blob is refused (file, chrome, chrome-extension, devtools, view-source, filesystem, ftp, javascript, an unreadable one)', schemes.map(() => 'scheme'), schemes.map(u => ref(u)));
  is('… and those four are not', ['ok', 'ok', 'ok', 'ok'], ['https://portal.example.com/a', 'http://portal.example.com/a', 'data:text/html,hi', 'blob:https://portal.example.com/1-2'].map(u => ref(u)));
  is('… the PDF viewer\'s own files only as parts of a page: a page of them, or any other extension\'s, is refused', ['ok', 'ok', 'scheme', 'scheme', 'scheme'],
     [ref('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/main.js', true), ref('chrome://resources/css/text_defaults_md.css', true),
      ref('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'), ref('chrome-extension://abcdefghijklmnopabcdefghijklmnop/x.js', true), ref('chrome://settings/', true)]);
  const home = ['http://127.0.0.1:8787/', 'http://127.9.8.7:8787/x', 'http://localhost:8787/', 'http://localhost.:8787/', 'http://ghost.localhost:8787/', 'http://[::1]:8787/',
    'http://[0:0:0:0:0:0:0:1]:8787/', 'http://[::ffff:127.0.0.1]:8787/', 'http://0.0.0.0:8787/', 'http://[::]:8787/', 'http://2130706433:8787/', 'http://0x7f.1:8787/', 'https://localhost:8787/'];
  is('the fleet\'s port on this machine is refused, by every spelling of this machine (127/8, localhost and its subdomains, ::1, v4-in-v6, 0.0.0.0, ::, a number)', home.map(() => 'fleet'), home.map(u => ref(u)));
  const api = ['http://127.0.0.1:9999/api/ghosts', 'http://127.0.0.1:9999/API/x', 'http://127.0.0.1:9999//api/x', 'http://127.0.0.1:9999/%61pi/x', 'http://localhost:9999/api'];
  is('… and /api/ on any port of it, however the path is spelled', api.map(() => 'fleet'), api.map(u => ref(u)));
  is('… while the fleet\'s port elsewhere loads', ['ok', 'ok'], ['https://portal.example.com:8787/', 'https://portal.example.com/api/x'].map(u => ref(u)));
  // A shared (CGNAT) address is spelled in parts: dotted, it would read to the repo's leak sweep as a tailnet's.
  const shared = ['100', '64', '0', '1'].join('.');
  const near = ['http://127.0.0.1:9999/login', 'http://localhost:9999/apiary', 'http://10.1.2.3/', 'http://192.168.1.1:8080/', 'http://172.16.0.9/', 'http://169.254.169.254/latest',
    `http://${shared}/`, 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://printer.local/', 'http://db.internal/', `http://${os.hostname()}/`];
  is('every other address of this computer or its network is refused: another port, private, link-local, shared (CGNAT), its IPv6 kinds, .local, .internal, its own name', near.map(() => 'local'), near.map(u => ref(u)));
  const stub = (u) => { const r = GB.refusalOf(u, [8787], false, [9999, 8787]); return r ? r.why : 'ok'; };
  is('the suite\'s stub ports load on loopback alone, and never make the fleet\'s own port or /api/ a way through', ['ok', 'ok', 'local', 'fleet', 'fleet'],
     ['http://127.0.0.1:9999/login', 'http://localhost:9999/x', 'http://10.1.2.3:9999/', 'http://127.0.0.1:8787/', 'http://127.0.0.1:9999/api/x'].map(stub));
  const k = (s) => { const x = GB.parseKey(s); return x ? `${x.key}/${x.keyCode}/${x.modifiers}/${x.text ?? ''}/${x.name}` : null; };
  is('keys are real keys: enter, ctrl+a, shift+tab, a digit; nonsense is none', ['Enter/13/0/\r/enter', 'a/65/2//ctrl+a', 'Tab/9/8//shift+tab', '7/55/0/7/7', null],
     [k('Enter'), k('ctrl+a'), k('shift+Tab'), k('7'), k('hyper+q')]);
}

// ── the tool, against a real browser ────────────────────────────────────────────────────────────
const found = GB.findBrowser();
const PASS = 'Pw-7Hq2-steady-heron', USER = 'heron-user-7781', CODE = '482913', TYPED = 'typed-secret-zq81';
// Two more sign-ins' passwords, for the pages that move a value (stub-portal /echo-login, /swap): one
// that an address, a form and a script each spell differently (a space, /, &, +, a letter beyond
// ASCII), and one the page copies into text fields. Neither is asked of the profile at the end: the
// first is in the next page's address and title, which the browser keeps in its history
// (docs/ghosts/browser.md §4, what none of this covers), and nothing here keeps the second out of
// what the browser saves of a tab, though one measured run found it nowhere in the profile.
// A third, for the page that writes what its field holds into its own text (stub-portal /reflect),
// neither in its title nor its address, and not asked of the profile either, for the second's reason.
const ECHO = 'echo pw/7&q+Z ñ-quiet', SWAP = 'Sw-4Kd9-quiet-lark', REFLECT = 'Rf-8Lm3-quiet-wren';
const SECRETS = [PASS, USER, CODE, TYPED, ECHO, SWAP, REFLECT];
// What key says to a key that copies, cuts or pastes while a field holds a filled value: spelled out
// here, not taken from the lib, so the row asks for the words the docs give.
const MOVES = 'no key was pressed: that key copies, cuts or pastes, and a field in this browser holds a value a sign-in filled, '
  + 'which nothing may carry anywhere else. To put text in a field, use type.';
// Every spelling of ECHO a result could carry it in, and how many of them a text holds.
const SPELLED = [ECHO, encodeURIComponent(ECHO), new URLSearchParams({ p: ECHO }).toString().slice(2)];
const spelled = (s) => SPELLED.filter(x => String(s).includes(x)).length;
// What the browser must never bring back: a file of the owner's, and the fleet's own answers.
const FILE_CANARY = 'planted-file-canary-quiet-tern-5531', FLEET_CANARY = 'fleet-answer-canary-amber-otter-8817';
let fleetHits = [], extraHits = [], extraPorts = [];

// The stand-in server: every check is recorded; the sign-in is for one origin, and a submit to /form
// is held while `holdForm` is on, and one of the code page's forms while `holdCode` is. A fill is
// done as fleet-serve does it (lib/ghost-signins.mjs browser-fill): through the browser's control
// socket, for the ticket the tool sent, asked first whether it waits on it and then given the value;
// the tool is answered "filled" or the words, and never the value. `secretAsks` are those fills.
const asked = [], secretAsks = [];
let allowed = '', holdForm = true, holdCode = false;
// The 'flip' sign-in's value is answered only once the page has turned its form into a GET one
// (stub-portal flip): a form changed while the value is on its way.
let beforeFlip = null;
const server = http.createServer((req, res) => {
  // Anything but the tool's own POSTs is a page reaching the fleet: counted, and answered with the
  // canary, as fleet-serve would answer a page of its own.
  if (req.method !== 'POST') { fleetHits.push(req.url); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<p>${FLEET_CANARY}</p>`); return; }
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(b); } catch {}
    // A check's answer names the ports this server answers on, as fleet-serve's does: here one more
    // than serve.json says, which only that answer can make the fleet's.
    const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(req.url === '/api/ghosts/browser-check' ? { ...o, ports: extraPorts } : o)); };
    if (req.url === '/api/ghosts/browser-check') {
      asked.push(body);
      if (body.did) return reply({ verdict: 'allow' });
      const t = body.target || {};
      if ((body.action === 'password' || body.action === 'code') && body.origin !== allowed)
        return reply({ verdict: 'deny', reason: `That sign-in is for ${allowed}, not for ${body.origin}. Nothing was done. Do not try another way; tell the owner in one line.` });
      if (holdForm && (body.action === 'click' || body.action === 'key') && t.form && /\/form$/.test(t.form.action || '') && (t.submits || body.key === 'enter'))
        return reply({ verdict: 'hold', reason: 'The owner was asked about "Send report" and has not said yes. Nothing was done.' });
      if (holdCode && (body.action === 'click' || body.action === 'key') && t.form && /\/login\/code(\/resend)?$/.test(t.form.action || '') && (t.submits || body.key === 'enter'))
        return reply({ verdict: 'hold', reason: 'The owner was asked and has not said yes. Nothing was done.' });
      return reply({ verdict: 'allow' });
    }
    if (req.url === '/api/ghosts/browser-fill') {
      secretAsks.push(body);
      if (body.origin !== allowed) return reply({ ok: false, text: 'That sign-in is not for this site' });
      const c = control(GS.stateDirOf(body.dir));
      const q = { op: 'fill', ticket: body.ticket, signin: body.signin, what: body.what, origin: body.origin };
      const value = body.signin === 'echo' ? ECHO : body.signin === 'swap' ? SWAP : body.signin === 'reflect' ? REFLECT : body.what === 'password' ? PASS : body.what === 'username' ? USER : CODE;
      return (async () => {
        const p = await c.ask(q, 15000);
        // /flip-login turns its form into a GET one while the value is on its way: after the
        // browser said it waits for it, before the value reaches it.
        if (p.ok === true && body.signin === 'flip' && beforeFlip) await beforeFlip();
        const set = p.ok === true ? await c.ask({ ...q, value }, 30000) : p;
        c.close();
        reply(set.ok === true ? { ok: true, text: 'filled' } : { ok: false, text: `not filled (${set.why || 'no answer'})`, ...(set.why ? { why: set.why } : {}) });
      })();
    }
    if (req.url === '/api/ghosts/browser-signins') return reply({ signins: [{ id: 'portal', label: 'Billing portal', origin: allowed, code: 'totp' }] });
    res.writeHead(404); res.end('{}');
  });
});
// A WebSocket a page opens is no request of the engine's to pause: the proxy is what refuses it.
server.on('upgrade', (req, sock) => { fleetHits.push(`WS ${req.url}`); sock.destroy(); });
// Another port of this machine, and this machine's address on its network (if it has one): neither
// the fleet's nor a stub, and no page reaches them.
let nearHits = [];
const near = http.createServer((req, res) => { nearHits.push(req.url); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<p>${FLEET_CANARY}</p>`); });
near.on('upgrade', (req, sock) => { nearHits.push(`WS ${req.url}`); sock.destroy(); });
const lanAddr = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address || null;
const lan = http.createServer((req, res) => { nearHits.push(`LAN ${req.url}`); res.writeHead(200); res.end(FLEET_CANARY); });

function ghostDir(name, label) {
  const d = path.join(tmp, 'ghosts', name);
  fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(d, '.ghost.json'), JSON.stringify({ name: label, slug: name, created: 1 }));
  return d;
}
// `node`: flags for node itself, before the tool's path (the run-1 session's --import of press-timing).
function mcp(dir, serve, env = {}, node = []) {
  const e = { ...process.env, CLAUDE_FLEET_SOCK: 'fleet-test', CLAUDE_FLEET_SLOT: path.basename(dir), ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  const p = spawn(process.execPath, [...node, MCP, '--dir', dir, '--serve', serve], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '', buf = '', id = 0;
  const waits = new Map();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    out += d; buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
    }
  });
  p.stderr.on('data', (d) => { err += d; });
  const exited = new Promise(r => p.on('exit', (c, s) => r(c ?? s)));
  const rpc = (method, params, ms = 90000) => new Promise((res) => {
    const i = ++id;
    const t = setTimeout(() => { waits.delete(i); res({ timeout: true }); }, ms);
    waits.set(i, (m) => { clearTimeout(t); res(m); });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`);
  });
  const call = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args });
    if (m.timeout) return { text: `(no answer to ${name})`, error: true };
    const c = m.result?.content || [];
    return { text: c.filter(x => x.type === 'text').map(x => x.text).join('\n'), error: !!m.result?.isError, image: c.find(x => x.type === 'image') };
  };
  const end = async () => { p.stdin.end(); const t = setTimeout(() => p.kill('SIGKILL'), 40000); const c = await exited; clearTimeout(t); return c; };
  return { p, rpc, call, end, out: () => out, err: () => err };
}
// The owner's side: the control socket, one JSON line each way, each carrying this launch's token
// as fleet-serve and the live view send it: read from the state folder when it asks. `token`
// overrides it: null sends none.
function control(state, { token } = {}) {
  const c = net.connect(GS.SOCK_OF(state));
  let buf = '', ended = false;
  c.on('close', () => { ended = true; });
  const waiters = [], frames = [];
  c.setEncoding('utf8');
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.frame) { frames.push(m); continue; }
      const w = waiters.shift(); if (w) w(m);
    }
  });
  c.on('error', () => {});
  const ready = new Promise((res) => { c.once('connect', () => res(true)); c.once('error', () => res(false)); });
  const ask = async (o, ms = 90000) => {
    if (!(await ready)) return { error: 'no connection' };
    const k = token !== undefined ? token : read(GS.TOKEN_OF(state)).trim();
    return new Promise((res) => { const t = setTimeout(() => res({ timeout: true }), ms); waiters.push((m) => { clearTimeout(t); res(m); }); c.write(`${JSON.stringify(k === null ? o : { ...o, token: k })}\n`); });
  };
  return { ask, frames, close: () => c.destroy(), ended: () => ended };
}
const refOf = (tree, re) => { const l = String(tree).split('\n').find(x => re.test(x)); const m = l && /\[(e\d+)/.exec(l); return m ? m[1] : null; };
const lineOf = (tree, re) => String(tree).split('\n').find(x => re.test(x)) || '';
function procs() {
  let out = '';
  try { out = execFileSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'command='], { encoding: 'utf8', maxBuffer: 64 << 20 }); } catch {}
  return out.split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => ({ pid: +m[1], pgid: +m[2], cmd: m[3] }));
}
const ofProfile = (profile) => procs().filter(p => p.cmd.includes(`--user-data-dir=${profile}`)).map(p => p.pid);
const ofGroup = (pgid) => procs().filter(p => p.pgid === pgid).map(p => p.pid);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const singletons = (profile) => GB.SINGLETONS.filter(f => there(path.join(profile, f)));
// The TCP ports these processes listen on, each as words. On a Mac lsof; on Linux the kernel's own
// table, matched to each process's sockets by inode.
function listening(pids) {
  if (!pids.length) return [];
  if (MAC) {
    try { return execFileSync('lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(l => l.startsWith('n')); }
    catch (e) { return e.status === 1 && !String(e.stdout || '').trim() ? [] : [`lsof failed: ${e.message}`]; }
  }
  const inodes = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) for (const l of read(f).split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] === '0A') inodes.add(c[9]); }
  const hits = [];
  for (const pid of pids) {
    let fds = [];
    try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch {}
    for (const fd of fds) { let l = ''; try { l = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch {} const m = /^socket:\[(\d+)\]$/.exec(l); if (m && inodes.has(m[1])) hits.push(`${pid} listens`); }
  }
  return hits;
}
// A PNG, decoded here (inflate, then undo each row's filter), so a picture can be asked what colour
// a place in it is with no dependency.
function png(b64) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, depth = 0, ctype = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('ascii', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error(`a PNG of depth ${depth}, colour type ${ctype}`);
  const bpp = ctype === 6 ? 4 : 3, stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride), prev = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev ? prev[x] : 0, c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
  }
  return { w, h, colours: (x0, y0, x1, y1) => { const s = new Set(); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * stride + x * bpp; s.add(`${px[i]},${px[i + 1]},${px[i + 2]}`); } return [...s]; } };
}
// Every file of a folder that holds one of these strings, as UTF-8 or UTF-16.
function holding(dir, words) {
  const hits = [];
  const walk = (d) => {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        let b;
        try { b = fs.readFileSync(p); } catch { continue; }
        for (const w of words) if (b.includes(Buffer.from(w, 'utf8')) || b.includes(Buffer.from(w, 'utf16le'))) hits.push(`${path.relative(dir, p)} holds ${w === PASS ? 'the password' : w === USER ? 'the username' : w === CODE ? 'the code' : 'typed text'}`);
      }
    }
  };
  walk(dir);
  return hits;
}
const shown = (r) => (r.error ? `refused: ${r.text}` : r.text);

if (!found.ok) {
  skipRow('Ghosts: a browser of its own, run for real', 'no chrome or chromium on this machine');
} else {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const serveFile = path.join(tmp, 'serve.json');
  fs.writeFileSync(serveFile, JSON.stringify({ port: server.address().port }));
  const extra = http.createServer((req, res) => { extraHits.push(req.url); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<p>${FLEET_CANARY}</p>`); });
  await new Promise(r => extra.listen(0, '127.0.0.1', r));
  extraPorts = [extra.address().port];
  const site = await portal({ username: USER, password: PASS, code: CODE });
  allowed = new URL(site.base).origin;
  beforeFlip = () => site.flip();
  // The positive control for the port check: a port this helper listens on is seen.
  const probe = net.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  is('the port check sees a port where there is one (this helper\'s own)', true, listening([process.pid]).length > 0);
  probe.close();

  try {
    // ── run 1: the ghost's tools, headless ──
    const dir = ghostDir('steady-heron', 'Steady Heron');
    const state = GS.stateDirOf(dir);
    const profile = GS.PROFILE_OF(state);
    const sock = GS.SOCK_OF(state), tok = GS.TOKEN_OF(state);
    // Its presses are timed as the file `timing` says, and as they are while it says nothing.
    const timing = path.join(tmp, 'press-timing');
    const m = mcp(dir, serveFile, { GF_PRESS_TIMING: timing }, [`--import=${pathToFileURL(PRESS_TIMING).href}`]);
    const init = await m.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'suite', version: '1' } });
    is('the server says it is ghost-browser', 'ghost-browser', init.result?.serverInfo?.name);
    const list = await m.rpc('tools/list', {});
    is('its tools are exactly those of the contract', ['open', 'tree', 'look', 'click', 'type', 'key', 'refill', 'wait', 'tabs', 'focus', 'signins', 'password', 'code', 'watch', 'done'],
       (list.result?.tools || []).map(t => t.name));
    const ctl = control(state);
    const oldTok = read(GS.TOKEN_OF(state)).trim();
    const st0 = await ctl.ask({ op: 'state' });
    is('the control socket is there before any browser, 0600 in a 0700 folder, and says headless and not running', ['600', '700', 'headless', false],
       [mode(sock), mode(state), st0.mode, st0.running]);
    is('… beside this launch\'s token: 32 random bytes, in a 0600 file', [true, '600'], [/^[0-9a-f]{64}$/.test(read(tok).trim()), mode(tok)]);
    // The token, refused three ways: none, a wrong one, and (below) the launch before's. Each is
    // answered no, the connection is closed, and nothing it asked is done.
    const bad = async (token) => { const c = control(state, { token }); const a = await c.ask({ op: 'show', how: 'view' }, 5000); let w = 0; while (!c.ended() && w < 3000) { await sleep(50); w += 50; } c.close(); return [a.ok, a.why, c.ended()]; };
    const none = await bad(null), wrong = await bad('f'.repeat(64));
    is('a control call with no token is refused and its connection closed, and one with a wrong token too', [[false, 'bad-token', true], [false, 'bad-token', true]], [none, wrong]);
    is('… and neither was done: still headless', 'headless', (await ctl.ask({ op: 'state' })).mode);
    is('… and no browser was started for it', [], ofProfile(profile));

    let r = await m.call('open', { url: `${site.base}/login` });
    is('open: the sign-in page', 'Opened "Sign in"', r.text.slice(0, 16));
    is('… asked first, with the address and its origin', ['open', `${site.base}/login`, allowed], [asked[0]?.action, asked[0]?.url, asked[0]?.origin]);
    const st1 = await ctl.ask({ op: 'state' });
    const pid1 = st1.pid;
    const argv1 = procs().find(p => p.pid === pid1)?.cmd || '';
    is('the browser runs headless over a pipe, and with no debugging port', [true, true, false],
       [/--headless/.test(argv1), argv1.includes('--remote-debugging-pipe'), argv1.includes('--remote-debugging-port')]);
    is('… with its profile in its state folder, outside the ghost\'s own folder', [true, false], [argv1.includes(`--user-data-dir=${profile}`), profile.startsWith(`${dir}/`)]);
    is('… and it leads a process group of its own', pid1, procs().find(p => p.pid === pid1)?.pgid);
    const all1 = ofProfile(profile);
    is('no process of it listens on any TCP port', [], listening(all1));
    is('… and there is more than one process of it (the check is not of an empty list)', true, all1.length > 1);
    is('the profile and the state folder are 0700', ['700', '700'], [mode(profile), mode(state)]);

    let t = await m.call('tree');
    const user = refOf(t.text, /textbox "Username"/), pw = refOf(t.text, /textbox "Password"/), signIn = refOf(t.text, /button "Sign in"/);
    is('tree: refs for the username, the password and the button', [true, true, true], [!!user, !!pw, !!signIn]);
    is('… the password field is named one, the button as one that submits', [true, true],
       [/\bpassword\b/.test(lineOf(t.text, /textbox "Password"/)), /submits/.test(lineOf(t.text, /button "Sign in"/))]);
    r = await m.call('signins');
    is('signins: the id, label, site and how a code comes, and no secret', [true, true, true, true, false],
       [r.text.includes('portal:'), r.text.includes('"Billing portal"'), r.text.includes(allowed), /authenticator/.test(r.text), SECRETS.some(s => r.text.includes(s))]);
    is('… asked first', 'signins', asked.at(-1)?.action);
    r = await m.call('password', { signin: 'portal', ref: pw, username_ref: user });
    is('password: answers "filled"', 'filled', shown(r));
    is('… after asking the check for that sign-in, on the field\'s origin', ['password', 'portal', allowed, true],
       [asked.at(-1)?.action, asked.at(-1)?.signin, asked.at(-1)?.origin, asked.at(-1)?.target?.password]);
    is('… and the server for the password, then the username, for that origin', [['password', allowed], ['username', allowed]],
       secretAsks.map(s => [s.what, s.origin]));
    t = await m.call('tree');
    is('tree after the fill: both fields read [secret], and neither value is there', [true, true, false],
       [/\[secret\]/.test(lineOf(t.text, /textbox "Password"/)), /\[secret\]/.test(lineOf(t.text, /textbox "Username"/)), SECRETS.some(s => t.text.includes(s))]);
    const t0 = Date.now();
    r = await m.call('click', { ref: refOf(t.text, /button "Sign in"/) });
    const t1 = Date.now();
    const clickAsk = asked.filter(a => a.action === 'click' && !a.did).at(-1);
    is('click: the button is asked with what it is (submits, its form\'s method and action, its origin)', [true, 'post', `${site.base}/login`, allowed],
       [clickAsk?.target?.submits, clickAsk?.target?.form?.method, clickAsk?.target?.form?.action, clickAsk?.origin]);
    is('… and claims the sign-in whose password was just set into its form, and no code', ['portal', true, null], [clickAsk?.signin, clickAsk?.filled, clickAsk?.field ?? null]);
    is('… and the press went to the code page, which the answer says', true, r.text.includes(`${site.base}/login/code`));
    is('… and the server is told what it did', ['click', 'navigated', `${site.base}/login/code`], [asked.at(-1)?.action, asked.at(-1)?.did?.effect, asked.at(-1)?.did?.url]);
    r = await m.call('click', { ref: user });
    is('a ref from before the page changed is gone, and says read the page again', [true, true], [r.error, /tree/.test(r.text)]);
    t = await m.call('tree');
    const codeRef = refOf(t.text, /textbox "Code"/);
    is('the code field is named a code', true, /\bcode\b/.test(lineOf(t.text, /textbox "Code"/).replace(/"Code"/, '')));
    r = await m.call('code', { signin: 'portal', ref: codeRef });
    is('code: "filled"', 'filled', shown(r));
    const since = secretAsks.at(-1)?.since;
    is('… asked of the server as a code, since the press that sent the sign-in', ['code', true], [secretAsks.at(-1)?.what, since >= t0 && since <= t1]);
    // What the code page's presses claim (docs/ghosts/browser.md §3, the code's bounds), each held here
    // so the page stays: another form's submit claims nothing, nor Enter in a code field the ghost
    // typed into after the fill; the code tool's own fill claims it again.
    holdCode = true;
    await m.call('click', { ref: refOf(t.text, /button "Send a new code"/) });
    const resendAsk = asked.filter(a => a.action === 'click' && !a.did).at(-1);
    await m.call('key', { key: 'enter', ref: refOf(t.text, /checkbox "Remember this device"/) });
    const besideAsk = asked.filter(a => a.action === 'key' && !a.did).at(-1);
    await m.call('type', { ref: codeRef, text: '9' });
    await m.call('key', { key: 'enter', ref: codeRef });
    const typedAsk = asked.filter(a => a.action === 'key' && !a.did).at(-1);
    is('(2) a submit of another form on the code page claims nothing', [true, '/login/code/resend', null, null],
       [resendAsk?.target?.submits, new URL(resendAsk?.target?.form?.action || 'http://x/').pathname, resendAsk?.filled ?? null, resendAsk?.field ?? null]);
    is('(2) …nor Enter in another field of the code\'s own form', ['checkbox', '/login/code', null, null],
       [besideAsk?.target?.role, new URL(besideAsk?.target?.form?.action || 'http://x/').pathname, besideAsk?.filled ?? null, besideAsk?.field ?? null]);
    is('(1) …nor does Enter in the code field once the ghost typed into it: asked as any key in a form', ['enter', null, null],
       [typedAsk?.key, typedAsk?.filled ?? null, typedAsk?.field ?? null]);
    r = await m.call('code', { signin: 'portal', ref: codeRef });
    holdCode = false;
    is('… and the code tool fills it again', 'filled', shown(r));
    r = await m.call('key', { key: 'enter', ref: codeRef });
    const keyAsk = asked.filter(a => a.action === 'key' && !a.did).at(-1);
    is('key enter in the code field: asked as a key in a form', ['enter', 'post'], [keyAsk?.key, keyAsk?.target?.form?.method]);
    is('… claiming the code the code tool filled there, for that sign-in', ['portal', true, 'code'], [keyAsk?.signin, keyAsk?.filled, keyAsk?.field]);
    t = await m.call('tree');
    is('… and the ghost is signed in, through its own tools', true, t.text.includes('Signed in as the ghost'));
    r = await m.call('wait', { text: 'Your invoices are here', timeout: 5 });
    is('wait: text that is there is found', false, r.error);
    r = await m.call('wait', { text: 'never on this page', timeout: 1 });
    is('… and text that is not there is waited for, then said', [true, true], [r.error, /waited 1 s/.test(r.text)]);
    r = await m.call('wait', { url: '/inside' });
    is('… and an address', false, r.error);
    // The same Sign in, from a form that sends itself late, as a page that checks something first
    // does: where it went is the code page, however late it started going there. A press waits up to
    // 600 ms for its page to start loading and reads its answer about 760 ms after it; a form sent
    // at 680 ms, between the two, is caught by neither of those, and with the server holding its
    // answer for a second the new page lands long after the answer was read. 750 ms with no hold is
    // the shape a slow runner showed, where the new page lands while the old one is being read.
    const clickDid = () => asked.filter(a => a.action === 'click' && a.did).at(-1);
    // And all four again with the press's moments where a loaded machine puts them, on purpose
    // (press-timing.mjs): the tool hearing of the press 800 ms late, the press's handler run 300 ms
    // after it began, and the tool's thread held for 800 ms after the press, so that what the page
    // sent meanwhile is read in one go. The first and the last turned the frame row red with settle()
    // as #418 left it, its first window set after the press; the second is the one a window counted
    // from before the press could lose a late form on, which is why the page's own window is set
    // after it.
    for (const [how, words] of [['', ''], ['after 800', ', the tool hearing of the press 800 ms late'], ['before 300', ', the press\'s handler run 300 ms after it began'], ['stall 800', ', the tool\'s thread held 800 ms after the press']]) {
      fs.writeFileSync(timing, how);
      for (const [late, hold, form] of [[680, 1000, 'sends itself 680 ms after the press and its answer is held a second'], [750, 0, 'sends itself 750 ms after the press']]) {
        await m.call('open', { url: `${site.base}/login?late=${late}${hold ? `&hold=${hold}` : ''}` });
        t = await m.call('tree');
        await m.call('password', { signin: 'portal', ref: refOf(t.text, /textbox "Password"/), username_ref: refOf(t.text, /textbox "Username"/) });
        t = await m.call('tree');
        r = await m.call('click', { ref: refOf(t.text, /button "Sign in"/) });
        is(`a sign-in form that ${form}${words}: the press went to the code page, which the answer and the server are told`,
           [true, 'navigated', `${site.base}/login/code`], [r.text.includes(`went to ${site.base}/login/code`), clickDid()?.did?.effect, clickDid()?.did?.url]);
      }
      // And the other way: a press that changes the page and goes nowhere says so, and one that changes
      // nothing while a frame of the page starts loading late (an ad reloading itself, 700 ms after the
      // press, its answer held 4 s) is answered without waiting for that frame.
      await m.call('open', { url: `${site.base}/ad-frame?late=700&hold=4000` });
      t = await m.call('tree');
      r = await m.call('click', { ref: refOf(t.text, /button "Show more"/) });
      is(`a press that changes the page and goes nowhere${words}: changed, and so said`, [true, 'changed', `${site.base}/ad-frame?late=700&hold=4000`],
         [/Something on the page changed/.test(r.text), clickDid()?.did?.effect, clickDid()?.did?.url]);
      t = await m.call('tree');
      const ad0 = site.slow();
      r = await m.call('click', { ref: refOf(t.text, /button "Refresh the ad"/) });
      const ad1 = site.slow();
      is(`a press that changes nothing while a frame of the page starts loading late${words}: none, answered while that frame still waits on its answer`,
         [true, 'none', 1, 0], [/Nothing readable on the page changed/.test(r.text), clickDid()?.did?.effect, ad1.asked - ad0.asked, ad1.answered - ad0.answered]);
    }
    fs.writeFileSync(timing, '');
    // A code goes only into a field that reads as one: the engine refuses any other itself, though the
    // check here let it (SET_FN), and a field marked only by its autocomplete takes one, and takes
    // another once that autocomplete has been turned off.
    await m.call('open', { url: `${site.base}/mask` });
    t = await m.call('tree');
    r = await m.call('code', { signin: 'portal', ref: refOf(t.text, /textbox "Plain"/) });
    is('code into a field with no mark of a code: refused by the engine itself', 'refused: that is not a field this goes into. Nothing was filled.', shown(r));
    await m.call('open', { url: `${site.base}/otp-only` });
    t = await m.call('tree');
    const only = refOf(t.text, /textbox "Enter it here"/);
    const once = await m.call('code', { signin: 'portal', ref: only });
    t = await m.call('tree');
    const again = await m.call('code', { signin: 'portal', ref: refOf(t.text, /textbox "Enter it here"/) });
    const onlyAsk = asked.filter(a => a.action === 'code').at(-1);
    is('…into a field marked only autocomplete=one-time-code: filled, and filled again, read as a field for a code both times', ['filled', 'filled', true],
       [shown(once), shown(again), onlyAsk?.target?.otp]);

    // A picture with the secrets on it, written where they would show.
    await m.call('open', { url: `${site.base}/mask` });
    t = await m.call('tree');
    const mpw = refOf(t.text, /textbox "Password"/), plain = refOf(t.text, /textbox "Plain"/), acct = refOf(t.text, /textbox "Account"/);
    r = await m.call('password', { signin: 'portal', ref: mpw, username_ref: acct });
    is('a password field in no form at all is filled as before: it sends nothing by itself', 'filled', shown(r));
    r = await m.call('type', { ref: mpw, text: TYPED, replace: true });
    const typeAsk = asked.filter(a => a.action === 'type').at(-1);
    is('type into a password field: the check is told how many characters, never which', [TYPED.length, false], [typeAsk?.length, 'text' in (typeAsk || {})]);
    is('… and the answer says only that the field holds it, and no count', [true, false], [/It holds what you typed\./.test(r.text), /[0-9] character/.test(r.text)]);
    r = await m.call('type', { ref: plain, text: ' and more' });
    is('type into an ordinary field: the check is told the text', ' and more', asked.filter(a => a.action === 'type').at(-1)?.text);
    r = await m.call('look');
    let img = null;
    try { img = r.image ? png(r.image.data) : null; } catch (e) { img = null; is('the picture decodes', 'a PNG', e.message); }
    is('look: a picture of the page, 1280×900', [true, 1280, 900], [!!img, img?.w, img?.h]);
    is('… the password field in it is one solid box', ['17,17,17'], img ? img.colours(42, 122, 340, 160) : null);
    is('… and so is an ordinary field a username was filled into', ['17,17,17'], img ? img.colours(42, 322, 340, 360) : null);
    is('… and the plain field beside them is not covered', true, img ? img.colours(42, 222, 340, 260).length > 1 : null);
    t = await m.call('tree');
    is('… and the covers went on, and came off again after the picture', true, t.text.includes('covers seen 2, covers now 0'));
    is('… and no picture is kept anywhere in the ghost\'s folder', [], (() => { const out = []; const w = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (p === profile) continue; if (e.isDirectory()) w(p); else if (/\.(png|jpe?g)$/i.test(e.name)) out.push(path.relative(dir, p)); } }; w(dir); return out; })());
    await m.call('open', { url: `${site.base}/mask?evil=1` });
    r = await m.call('look');
    is('a page that takes the cover away gets no picture', [true, false, true], [r.error, !!r.image, /removed a cover/.test(r.text)]);

    // ── the value, wherever it goes (docs/ghosts/browser.md §4) ──
    // In a block of its own: its names are its own.
    {
      // A GET form would send what is in it in the address it goes to: it is not filled, and the value
      // is not even asked for. Four ways a form is one.
      for (const [where, how] of [['/get-login', 'method=get'], ['/nomethod-login', 'no method'], ['/formmethod-login', 'a submit button with formmethod=get'],
        ['/formmethod-login?how=image', 'an image button outside it with formmethod=get']]) {
        await m.call('open', { url: `${site.base}${where}` });
        t = await m.call('tree');
        const n0 = secretAsks.length;
        r = await m.call('password', { signin: 'portal', ref: refOf(t.text, /textbox "Password"/), username_ref: refOf(t.text, /textbox "Username"/) });
        const did = asked.at(-1);
        const after = await m.call('tree');
        is(`a sign-in form with ${how}: nothing filled, and the ghost is told why in fixed words and to tell the owner`, [true, true, true, true, false],
           [r.error, /^nothing was filled: this form would send the password in the page's address \(a GET form\)/.test(r.text), /tell the owner in one line/.test(r.text),
            /\[secret, empty\]/.test(lineOf(after.text, /textbox "Password"/)), /value "|\[secret/.test(lineOf(after.text, /textbox "Username"/))]);
        is(`… (${how}) and no value was asked of the server for it`, 0, secretAsks.length - n0);
        if (where === '/get-login') {
          is('… and the owner hears of it: the server is told the fill did not happen, and why', ['password', 'portal', 'unfilled', 'get'],
             [did?.action, did?.signin, did?.did?.effect, did?.did?.why]);
          // The page is a GET form: its Sign in sends the fields in the address, and they are empty.
          await m.call('click', { ref: refOf(after.text, /button "Sign in"/) });
          is('… and its Sign in sends the fields in the address, which hold nothing of the sign-in\'s', [1, false],
             [site.got().length, site.got().some(q => SECRETS.some(s => q.includes(encodeURIComponent(s))))]);
        }
      }
      // A form that turns into a GET one while the value is on its way: the set itself refuses it.
      await m.call('open', { url: `${site.base}/flip-login` });
      t = await m.call('tree');
      const nf = secretAsks.length;
      r = await m.call('password', { signin: 'flip', ref: refOf(t.text, /textbox "Password"/) });
      t = await m.call('tree');
      is('a form that turns into a GET one while the value is on its way: the set refuses it, in the same words, and the field stays empty', [1, true, true, true],
         [secretAsks.length - nf, r.error, /\(a GET form\)/.test(r.text), /\[secret, empty\]/.test(lineOf(t.text, /textbox "Password"/))]);

      // A POST sign-in whose next page puts the password in its address, its title, its text and a link:
      // every result says [secret] where it was, in no spelling of it, and so does what the server is told.
      await m.call('open', { url: `${site.base}/echo-login` });
      t = await m.call('tree');
      r = await m.call('password', { signin: 'echo', ref: refOf(t.text, /textbox "Password"/) });
      const clicked = await m.call('click', { ref: refOf(t.text, /button "Sign in"/) });
      const echoDid = asked.filter(a => a.did).at(-1);
      t = await m.call('tree');
      const echoTabs = await m.call('tabs');
      const waited = await m.call('wait', { url: '/echo?p=' });
      is('a sign-in whose next page puts the password in its address: click\'s answer, tree, tabs and wait say [secret] there, and hold it in no spelling',
         ['filled', [0, true], [0, true], [0, true], [0, true]], [shown(r), ...[clicked, t, echoTabs, waited].map(x => [spelled(x.text), x.text.includes('[secret]')])]);
      is('… the tree has its title, text and link with [secret] in them', [true, true, true],
         [/^"Welcome \[secret\]" at /.test(t.text), t.text.includes('Your password is [secret]'), /link "Go on as \[secret\]"/.test(t.text)]);
      const stEcho = await ctl.ask({ op: 'state' });
      is('… and so do what the server is told the press did and the owner\'s state', [[0, true], [0, true]],
         [[spelled(JSON.stringify(echoDid)), String(echoDid?.did?.url).includes('[secret]')], [spelled(JSON.stringify(stEcho)), String(stEcho.url).includes('[secret]')]]);
      const part = await m.call('wait', { text: ECHO.slice(0, 7), timeout: 1 });
      const around = await m.call('wait', { text: 'Your password is', timeout: 5 });
      is('… and wait does not find part of the value, which would answer each guess at it, and does find the words around it', [true, false], [part.error, around.error]);

      // A field the page swaps, copies or turns into a text one after the value is set into it is covered
      // as the field it was set into: in the tree, and in a picture; in a frame too. The ordinary field
      // beside them is not.
      // Whichever reads the page first after the swap finds the field by what it holds, and from then
      // on it is a secret field to the others too: so each way of finding it is proved by a run in
      // which it reads first. `first` is tree, look, or a key sent to the focused field (the page's
      // Show password focuses the field it puts in, as real ones do).
      const swapped = async (where, first) => {
        await m.call('open', { url: `${site.base}${where}` });
        const s0 = await m.call('tree');
        const f = await m.call('password', { signin: 'swap', ref: refOf(s0.text, /textbox "Password"/) });
        await m.call('click', { ref: refOf(s0.text, /button "Show password"/) });
        if (first === 'key') { await m.call('key', { key: 'backspace' }); return { filled: shown(f), s: await m.call('tree') }; }
        await m.call('click', { ref: refOf(s0.text, /button "Copy below"/) });
        const x = { filled: shown(f) };
        const shoot = async () => { x.pic = await m.call('look'); try { x.im = x.pic.image ? png(x.pic.image.data) : null; } catch { x.im = null; } };
        if (first === 'look') await shoot();
        x.s = await m.call('tree');
        if (first !== 'look') await shoot();
        return x;
      };
      const coveredIn = (x, re) => { const l = lineOf(x.s.text, re); return [/\[secret\]$/.test(l), /value "/.test(l)]; };
      const solid = (x, top) => (x.im ? x.im.colours(42, top + 2, 340, top + 40) : [`no picture: ${x.pic.text}`]);
      for (const [where, how] of [['/swap', ''], ['/swap-framed', ', in a frame']]) {
        const x = await swapped(where, 'tree');
        is(`a password field the page replaces with a text one, value and all${how}: the tree says [secret] as for a secret field, not as a value`,
           ['filled', [true, false]], [x.filled, coveredIn(x, /textbox "Password"/)]);
        is(`… and so it does for the clone of it the page makes${how}`, [true, false], coveredIn(x, /textbox "Copy"/));
        is(`… and the ordinary field beside them still shows its own value${how}`, true, /value "an ordinary note"/.test(lineOf(x.s.text, /textbox "Note"/)));
        const y = await swapped(where, 'look');
        is(`… look, before any tree: the replaced field is one solid box${how}`, ['filled', ['17,17,17']], [y.filled, solid(y, 120)]);
        is(`… and the clone${how}`, ['17,17,17'], solid(y, 220));
        is(`… and the ordinary field is not covered${how}`, true, y.im ? y.im.colours(42, 322, 340, 360).length > 1 : `no picture: ${y.pic.text}`);
        is(`… and no result held the value${how}`, false, [x.s.text, x.pic.text, y.s.text, y.pic.text].some(s => s.includes(SWAP)));
        if (how) continue;
        // Once covered, covered: a key that changes what it holds leaves it covered (it holds part of the
        // value then, which the value alone would not cover).
        await m.call('key', { key: 'backspace', ref: refOf(x.s.text, /textbox "Password"/) });
        const s2 = await m.call('tree'), pic2 = await m.call('look');
        let im2 = null;
        try { im2 = pic2.image ? png(pic2.image.data) : null; } catch {}
        is('… and after a key takes a character off it, it is still [secret] and still covered, and the rest of it is in no result', [[true, false], ['17,17,17'], false],
           [coveredIn({ s: s2 }, /textbox "Password"/), im2 ? im2.colours(42, 122, 340, 160) : [`no picture: ${pic2.text}`], s2.text.includes(SWAP.slice(0, -1))]);
        // The key itself reads the field it goes to first: a key sent to the swapped field before any
        // tree or picture finds it holding the value, so what is left of it after the key is covered.
        const z = await swapped(where, 'key');
        is('… and a key sent to the swapped field before anything read it leaves it [secret], and the rest of it in no result', ['filled', [true, false], false],
           [z.filled, coveredIn(z, /textbox "Password"/), z.s.text.includes(SWAP.slice(0, -1))]);
      }
      // The same field turned into a text one in place: covered before this change too, by the field.
      {
        const x = await swapped('/swap?toggle=1', 'tree');
        is('a password field the page turns into a text one in place: still [secret], and still covered', ['filled', [true, false], ['17,17,17']],
           [x.filled, coveredIn(x, /textbox "Password"/), solid(x, 120)]);
      }

      // THE COVER FOLLOWS THE VALUE INTO TEXT: a page that writes what the field holds into its own text
      // has it covered there in a picture, in a line of the page, a line in an open shadow root and a
      // line in a frame of the same site, as the field it copied it to is. The line that holds nothing
      // is not covered. Each region is inside where the value is drawn (18 characters of 24px monospace
      // from x=40), so a cover over anything else does not pass for it.
      await m.call('open', { url: `${site.base}/reflect` });
      t = await m.call('tree');
      const rFill = await m.call('password', { signin: 'reflect', ref: refOf(t.text, /textbox "Password"/) });
      const rPic = await m.call('look');
      let rIm = null;
      try { rIm = rPic.image ? png(rPic.image.data) : null; } catch {}
      const inPic = (x0, y0, x1, y1) => (rIm ? rIm.colours(x0, y0, x1, y1) : [`no picture: ${rPic.text}`]);
      const rTree = await m.call('tree');
      is('a page that writes a filled value into a line of its text: the picture covers it there with one solid box', ['filled', ['17,17,17']],
         [shown(rFill), inPic(46, 228, 200, 244)]);
      is('… and in a line inside an open shadow root, and in a line in a frame of the same site', [['17,17,17'], ['17,17,17']],
         [inPic(46, 328, 200, 344), inPic(46, 428, 200, 444)]);
      is('… and in the field it copied it to', ['17,17,17'], inPic(42, 522, 340, 560));
      is('… and the line beside them that holds nothing is not covered', true, inPic(40, 624, 260, 648).length > 1);
      is('… and the tree says [secret] in each line, and neither answer holds the value', [true, false],
         [rTree.text.split('\n').filter(l => /^\s*- text /.test(l)).join(' ').split('[secret]').length - 1 >= 3, [rTree.text, rPic.text].some(x => x.includes(REFLECT))]);

      // A CODE SPLIT INTO ONE-CHARACTER BOXES: the code is set into one field and the page spreads it over
      // six boxes, one digit each. Every box of the group is then [secret] in the tree, with no digit in
      // it, and covered in a picture: when the code went into the first box, and when it went into a
      // field of its own and the boxes only copy it. Each is read first by a different tool (tree, then
      // look), since whichever reads the boxes first is what finds them.
      for (const [where, how, into, first] of [['/otp-boxes', 'set into the first of the boxes', /textbox "Box 1"/, 'tree'],
        ['/otp-boxes?apart', 'set into a field of its own and copied to the boxes by the page', /textbox "Verification code"/, 'look']]) {
        await m.call('open', { url: `${site.base}${where}` });
        t = await m.call('tree');
        const cFill = await m.call('code', { signin: 'portal', ref: refOf(t.text, into) });
        let cTree = null, cPic = null;
        if (first === 'tree') cTree = await m.call('tree');
        cPic = await m.call('look');
        if (!cTree) cTree = await m.call('tree');
        let cIm = null;
        try { cIm = cPic.image ? png(cPic.image.data) : null; } catch {}
        const six = [0, 1, 2, 3, 4, 5];
        is(`a code ${how}: every one of the six boxes is [secret] in the tree, and no digit is in it`, ['filled', six.map(() => true), false],
           [shown(cFill), six.map(i => /\[secret\]$/.test(lineOf(cTree.text, new RegExp(`textbox "Box ${i + 1}"`)))), /value "\d"/.test(cTree.text)]);
        is(`… (${first} first) and every box is one solid box in the picture`, six.map(() => ['17,17,17']),
           six.map(i => (cIm ? cIm.colours(42 + i * 56, 122, 86 + i * 56, 166) : [`no picture: ${cPic.text}`])));
      }
      // Five ordinary one-character boxes, with no code set into any of them: as before. Each shows what
      // it holds, none is [secret], and none is covered.
      await m.call('open', { url: `${site.base}/boxes` });
      const bTree = await m.call('tree'), bPic = await m.call('look');
      let bIm = null;
      try { bIm = bPic.image ? png(bPic.image.data) : null; } catch {}
      const five = [0, 1, 2, 3, 4];
      is('five ordinary one-character boxes with no code set into them: each shows what it holds, and none is [secret]', five.map(() => [true, false]),
         five.map(i => { const l = lineOf(bTree.text, new RegExp(`textbox "Box ${i + 1}"`)); return [l.includes(`value "${i + 1}"`), l.includes('[secret')]; }));
      is('… and none is covered in a picture', five.map(() => true), five.map(i => (bIm ? bIm.colours(42 + i * 56, 122, 86 + i * 56, 166).length > 1 : `no picture: ${bPic.text}`)));

      // KEYS THAT MOVE TEXT: while a field holds a filled value, a key that copies, cuts or pastes is not
      // pressed, and says so in fixed words. On Linux the browser maps these itself: at the commit before
      // this, Show password, then Control+A and Control+C in the field and Control+V in another, carried
      // a filled password into that other field and on with its form. The last row is that run, so on a
      // Linux leg it is red with the refusal taken away; on a Mac, where these keys move nothing, the
      // words are what goes red.
      await m.call('open', { url: `${site.base}/swap` });
      t = await m.call('tree');
      const kFill = await m.call('password', { signin: 'swap', ref: refOf(t.text, /textbox "Password"/) });
      await m.call('click', { ref: refOf(t.text, /button "Show password"/) });
      t = await m.call('tree');
      const kPw = refOf(t.text, /textbox "Password"/), kNote = refOf(t.text, /textbox "Note"/);
      const kAll = await m.call('key', { key: 'ctrl+a', ref: kPw });
      const chords = ['ctrl+c', 'Control+Shift+X', 'meta+v', 'CMD+C', 'alt+ctrl+V', 'shift+insert', 'ctrl+insert', 'shift+delete'];
      const kSaid = [];
      for (const k of chords) kSaid.push(await m.call('key', { key: k, ref: kPw }));
      is('while a field holds a filled value, every key that copies, cuts or pastes is refused, in fixed words', ['filled', false, chords.map(() => [true, MOVES])],
         [shown(kFill), kAll.error, kSaid.map(x => [x.error, x.text])]);
      const kPaste = await m.call('key', { key: 'ctrl+v', ref: kNote });
      t = await m.call('tree');
      is('… and Control+V in another field is refused too, and that field holds only its own value', [[true, MOVES], true, false],
         [[kPaste.error, kPaste.text], /value "an ordinary note"$/.test(lineOf(t.text, /textbox "Note"/)), t.text.includes(SWAP)]);
      // What is left once a key took a character off the value is part of it, and is held too.
      await m.call('key', { key: 'end', ref: kPw });
      await m.call('key', { key: 'backspace', ref: kPw });
      const kPart = await m.call('key', { key: 'ctrl+c', ref: kPw });
      is('… and so is one while that field holds what is left of the value once a key took a character off it', [true, MOVES], [kPart.error, kPart.text]);
    }

    // A press that sends, held and then let through.
    await m.call('open', { url: `${site.base}/form` });
    t = await m.call('tree');
    const note = refOf(t.text, /textbox "Note"/), sendBtn = refOf(t.text, /button "Send report"/);
    await m.call('type', { ref: note, text: 'monthly figures' });
    const dids = asked.filter(a => a.did).length;
    r = await m.call('click', { ref: sendBtn });
    is('a held press does nothing: the answer is the owner\'s words, and the form was not sent', [true, true, 0],
       [r.error, r.text.includes('has not said yes'), site.posted()]);
    is('… and no "did" is reported for it', dids, asked.filter(a => a.did).length);
    r = await m.call('key', { key: 'enter', ref: note });
    is('… Enter in the form\'s field is held the same way', [true, 0], [r.error, site.posted()]);
    holdForm = false;
    r = await m.call('click', { ref: sendBtn });
    is('… and once allowed, the same click sends it', [false, 1, true], [r.error, site.posted(), r.text.includes('/form')]);

    // Frames: one of another site, and one of this one.
    await m.call('open', { url: `${site.base}/framed` });
    t = await m.call('tree');
    is('tree reads into a frame of another site, and names it', true, t.text.includes(`- frame ${site.alt}`));
    is('… and into a frame of the same site', true, t.text.includes('A note from the same site'));
    const fUser = refOf(t.text, /textbox "Username"/), fPw = refOf(t.text, /textbox "Password"/), fBtn = refOf(t.text, /button "Sign in"/);
    const before = secretAsks.length;
    r = await m.call('password', { signin: 'portal', ref: fPw });
    is('password into a field whose frame is another site: refused in the server\'s words', [true, true], [r.error, r.text.includes('That sign-in is for')]);
    is('… the check was asked with the frame\'s own origin, not the page\'s', site.alt, asked.filter(a => a.action === 'password').at(-1)?.origin);
    is('… and no secret was asked for', before, secretAsks.length);
    r = await m.call('type', { ref: fUser, text: 'abc' });
    r = await m.call('click', { ref: fBtn });
    const fAsk = asked.filter(a => a.action === 'click' && !a.did).at(-1);
    is('a press in that frame is asked with its own origin and form', [site.alt, `${site.alt}/login`], [fAsk?.origin, fAsk?.target?.form?.action]);
    // Waited for, as a ghost would: the frame's own page may still be on its way when the click answers.
    const w = await m.call('wait', { text: 'That did not work.', timeout: 10 });
    is('… and lands there: the frame\'s sign-in says it did not work', 'landed', w.error ? `not landed; the click said: ${r.text}` : 'landed');
    t = await m.call('tree');
    is('… and its password field was never filled', true, /\[secret, empty\]/.test(lineOf(t.text, /textbox "Password"/)));

    await m.call('open', { url: `${site.base}/covered` });
    t = await m.call('tree');
    r = await m.call('click', { ref: refOf(t.text, /button "Press me"/) });
    t = await m.call('tree');
    is('a button with something laid over it is not clicked, and the answer says why', [true, true, true],
       [r.error, /something else is on top/.test(r.text), t.text.includes('not pressed')]);

    // Tabs.
    r = await m.call('open', { url: `${site.base}/other`, tab: 'new' });
    r = await m.call('tabs');
    is('tabs: two, the new one current', [true, true], [/^2\. .*\(you are here\)$/m.test(r.text), /^1\. /m.test(r.text)]);
    r = await m.call('focus', { tab: 1 });
    is('focus: back in the first', true, r.text.startsWith('Now in tab 1'));

    // A value filled in this tab, and a key that would paste pressed in the other one: refused there too.
    // Show password puts the value in a field nothing has read yet (the filled one is gone), so it is
    // the other tab's page that is read for it, not a field already marked secret.
    await m.call('open', { url: `${site.base}/swap` });
    t = await m.call('tree');
    await m.call('password', { signin: 'swap', ref: refOf(t.text, /textbox "Password"/) });
    await m.call('click', { ref: refOf(t.text, /button "Show password"/) });
    await m.call('focus', { tab: 2 });
    r = await m.call('key', { key: 'ctrl+v' });
    is('a key that pastes, in a tab whose page holds nothing, while a field in another tab holds a filled value: refused', [true, MOVES], [r.error, r.text]);

    // The profile, read here as well as at the end: the browser writes a tab's last few pages into
    // Default/Sessions with what their fields held, and the pages below would push the sign-in out
    // of it before the end. Closed first, so what it saves is on disk.
    await m.call('done');
    is('the profile holds no secret once the browser is closed after a sign-in and a code', [], holding(profile, [PASS, USER, CODE]));
    // done forgets every value: the same key is pressed again.
    await m.call('open', { url: `${site.base}/swap` });
    t = await m.call('tree');
    r = await m.call('key', { key: 'ctrl+c', ref: refOf(t.text, /textbox "Note"/) });
    is('… and after done, a key that copies is pressed again', [false, false], [r.error, r.text === MOVES]);

    // ── not a way around the guard: what a page may load ──
    const F = `http://127.0.0.1:${server.address().port}`, X = `http://127.0.0.1:${extra.address().port}`;
    const planted = path.join(tmp, 'planted.txt');
    fs.writeFileSync(planted, `${FILE_CANARY}\n`);
    const said = [];
    const call = async (n, a) => { const x = await m.call(n, a); said.push(x.text); return x; };
    const reach = (how, to = `${F}/api/canary`) => `${site.base}/reach/${how}?to=${encodeURIComponent(to)}`;
    const treeUntil = async (re, s = 8) => { let x; for (let i = 0; i < s * 4; i++) { x = await call('tree'); if (re.test(x.text)) break; await sleep(250); } return x; };
    fleetHits = []; extraHits = [];
    // What the fleet heard since the last row asked: each row answers for its own page.
    let h0 = 0;
    const heard = () => { const x = fleetHits.slice(h0); h0 = fleetHits.length; return x; };
    r = await call('open', { url: `file://${planted}` });
    t = await call('tree');
    is('open file:// is refused in words, and the file is not what the page shows', [true, true, false],
       [r.error, /nothing was (loaded|done)/i.test(r.text), t.text.includes(FILE_CANARY)]);
    heard();
    r = await call('open', { url: `${F}/api/canary` });
    is('open of the fleet\'s own port is refused, in words that say why, and the fleet heard nothing', [true, true, []],
       [r.error, /ghostfleet/.test(r.text), heard()]);
    r = await call('open', { url: `${X}/page` });
    is('… and of a port only the server\'s answer named', [true, []], [r.error, extraHits]);
    r = await call('open', { url: reach('iframe') });
    t = await call('tree');
    is('a page that frames the fleet: the frame shows nothing of it, the answer says so, and the fleet heard nothing', [false, true, []],
       [t.text.includes(FLEET_CANARY), /ghostfleet/.test(r.text + t.text), heard()]);
    r = await call('open', { url: reach('redirect') });
    is('a page that redirects there is not opened, and says so', [true, true, []], [r.error, /ghostfleet/.test(r.text), heard()]);
    r = await call('open', { url: reach('location') });
    t = await call('tree');
    is('a page that sends itself there by location= is refused, in words', [true, false, []],
       [/ghostfleet/.test(r.text + t.text), t.text.includes(FLEET_CANARY), heard()]);
    await call('open', { url: reach('fetch') });
    t = await treeUntil(/fetch (answered|refused)/);
    is('a page\'s fetch() there is refused, and the fleet heard nothing', [true, []], [/fetch refused/.test(t.text), heard()]);
    await call('open', { url: reach('worker') });
    t = await treeUntil(/worker (answered|refused)/);
    is('… and a worker\'s, started by the page', [true, []], [/worker refused/.test(t.text), heard()]);
    await call('open', { url: reach('oopif') });
    t = await treeUntil(/fetch (answered|refused)/);
    is('… and from a frame of another site, in a process of its own', [true, []], [/fetch refused/.test(t.text), heard()]);
    await call('open', { url: reach('data') });
    t = await treeUntil(/data frame (answered|refused)/);
    is('… and from a data: frame', [true, []], [/data frame refused/.test(t.text), heard()]);
    for (const [how, to] of [['img', `${F}/api/canary`], ['post', `${F}/api/canary`], ['ws', `${F.replace('http', 'ws')}/api/term/ws`]]) {
      await call('open', { url: reach(how, to) });
      t = await treeUntil(new RegExp(`${how} (answered|refused)`));
      is(`… and its ${how === 'img' ? 'image' : how === 'post' ? 'POST' : 'WebSocket (which no paused request sees: the proxy refuses it)'}`, [true, []], [t.text.includes(`${how} refused`), heard()]);
    }
    // ── the rest of this computer, and its network ──
    await new Promise(res => near.listen(0, '127.0.0.1', res));
    const N = `http://127.0.0.1:${near.address().port}`;
    r = await call('open', { url: `${N}/page` });
    is('open of another port of this machine is refused before the browser goes there, in words that say why, and nothing heard it', [true, true, []],
       [r.error, /this computer or its network/.test(r.text), nearHits]);
    for (const [how, to] of [['fetch', `${N}/x`], ['ws', `${N.replace('http', 'ws')}/x`], ['fetch', `http://localhost:${near.address().port}/x`]]) {
      const s0 = said.length;
      await call('open', { url: reach(how, to) });
      t = await treeUntil(new RegExp(`${how} (answered|refused)`));
      is(`… and a page's ${how === 'ws' ? 'WebSocket' : 'fetch()'} to it${/localhost/.test(to) ? ', by its name' : ''} is refused, in words, and nothing heard it`, [true, true, []],
         [t.text.includes(`${how} refused`), /this computer or its network/.test(said.slice(s0).join('\n') + (await call('tabs')).text), nearHits]);
    }
    if (lanAddr) {
      await new Promise(res => lan.listen(0, lanAddr, res));
      const L = `http://${lanAddr}:${lan.address().port}`;
      r = await call('open', { url: `${L}/page` });
      await call('open', { url: reach('fetch', `${L}/x`) });
      t = await treeUntil(/fetch (answered|refused)/);
      is('this machine\'s own address on its network: open is refused in words, a page\'s fetch() too, and nothing heard either', [true, true, true, []],
         [r.error, /this computer or its network/.test(r.text), t.text.includes('fetch refused'), nearHits]);
      lan.close();
    } else skipRow('Ghosts: a page cannot reach this machine\'s address on its network', 'this machine has no private IPv4 address');
    near.close();
    await call('open', { url: reach('link') });
    t = await call('tree');
    const nd = asked.filter(a => a.did).length;
    r = await call('click', { ref: refOf(t.text, /link "Open the report"/) });
    const rd = asked.filter(a => a.did).slice(nd).at(-1)?.did;
    is('a link there: the click says nothing was loaded, and its "did" says refused, and why', [true, 'refused', 'fleet', []],
       [/nothing was loaded/.test(r.text), rd?.effect, rd?.refused?.[0]?.why, heard()]);
    await call('open', { url: reach('tab') });
    t = await call('tree');
    r = await call('click', { ref: refOf(t.text, /button "Open the report in a new tab"/) });
    await sleep(1500);
    r = await call('tabs');
    is('… and a tab the page opens is held to the same, from its first request', [[], true], [heard(), /ghostfleet/.test(said.slice(-3).join('\n'))]);
    const tabsNow = (r.text.match(/^\d+\. /gm) || []).length;
    if (tabsNow > 1) { await call('focus', { tab: tabsNow }); await call('done'); }
    await call('open', { url: `${site.base}/login` });
    t = await call('tree');
    await call('open', { url: `${site.alt}/other` });
    const t2 = await call('tree');
    is('the other direction: the suite\'s stand-in site, on a port the suite names, still loads by either name', [true, true],
       [/heading "Sign in to the portal"/.test(t.text), !/ghostfleet/.test(t2.text) && t2.text.includes('"Other"')]);

    // Downloads, file choosers, permission prompts.
    const dlName = `ghost-download-${process.pid}.txt`;
    const dlDir = path.join(dir, '.browser', 'downloads');
    await call('open', { url: `${site.base}/downloads?name=${dlName}` });
    t = await call('tree');
    r = await call('click', { ref: refOf(t.text, /link "Get the file"/) });
    await sleep(1500);
    const named = [];
    const findName = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const q2 = path.join(d, e.name); if (e.name.includes(dlName.replace(/\.txt$/, ''))) named.push(path.relative(dir, q2)); if (e.isDirectory() && !e.isSymbolicLink()) findName(q2); } };
    findName(path.join(dir, '.browser'));
    const homes = [...new Set([os.homedir(), os.userInfo().homedir])].map(h => path.join(h, 'Downloads', dlName));
    is('a download is refused in words, and no file of it is anywhere: the browser\'s download folder, its profile, or Downloads', [true, [], [], []],
       [/never saves/.test(r.text), (() => { try { return fs.readdirSync(dlDir); } catch { return []; } })(), named, homes.filter(there)]);
    await call('open', { url: `${site.base}/upload` });
    t = await call('tree');
    const fileRef = refOf(t.text, /button "Attach a file"/);
    r = await call('click', { ref: fileRef });
    const r2 = await call('click', { ref: fileRef });
    t = await call('tree');
    is('a file input\'s chooser is refused in words, twice over (none stays open), and the page was given no file', [true, true, true],
       [/file chooser/.test(r.text), /file chooser/.test(r2.text), /"(no file|chooser closed, 0 files)"/.test(t.text)]);
    await call('open', { url: `${site.base}/perm` });
    t = await treeUntil(/told:/);
    is('a page asking for where the machine is, notifications, the camera or the microphone is told no', 'told: geolocation denied, notifications denied, camera denied, microphone denied',
       (/told: [^"]*/.exec(t.text) || [''])[0]);
    // Chrome's PDF viewer is an extension page: its own files are let through, as parts of a page.
    r = await call('open', { url: `${site.base}/invoice.pdf` });
    t = await treeUntil(/textbox "Page number"/);
    is('a PDF is drawn: the viewer\'s own files load, and nothing was refused', [true, true, false],
       [t.text.includes('frame chrome-extension://'), /textbox "Page number"/.test(t.text), /nothing was loaded/.test(r.text + t.text)]);
    is('no answer of any of that held the planted file or the fleet\'s own words', [false, false],
       [said.join('\n').includes(FILE_CANARY), said.join('\n').includes(FLEET_CANARY)]);

    // Closing.
    r = await m.call('done');
    const st2 = await ctl.ask({ op: 'state' });
    is('done closes it: not running, no process of it, no lock in its profile', [false, [], []], [st2.running, ofProfile(profile), singletons(profile)]);
    is('… and the profile stays', true, there(path.join(profile, 'Default')));
    r = await m.call('tabs');
    const pid2 = (await ctl.ask({ op: 'state' })).pid;
    is('the next call starts it again', [false, true], [r.error, !!pid2 && pid2 !== pid1]);
    ctl.close();
    const code1 = await m.end();
    is('the session\'s end closes it: exit 0, no process of its group or its profile, no lock, no socket', [0, [], [], [], false],
       [code1, ofGroup(pid2), ofProfile(profile), singletons(profile), there(sock)]);
    is('… and no process of the first launch either', [], ofGroup(pid1));
    is('… nor its token, and the ghost\'s own .browser holds its downloads and nothing of the profile', [false, []],
       [there(tok), fs.readdirSync(path.join(dir, '.browser')).filter(n => n !== 'downloads')]);
    // The launch before's token: the next session of the same ghost makes a new one.
    const old = oldTok;
    const mB = mcp(dir, serveFile);
    await mB.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'suite', version: '1' } });
    const stale = await bad(old);
    const fresh = control(state);
    is('the next session of the same ghost has a new token, and the one before is refused and its connection closed', [true, [false, 'bad-token', true], 'headless'],
       [!!read(tok).trim() && read(tok).trim() !== old, stale, (await fresh.ask({ op: 'state' })).mode]);
    fresh.close();
    await mB.end();
    const prefs = JSON.parse(read(path.join(profile, 'Default', 'Preferences')) || '{}');
    is('the profile still has the password manager and autofill off after the browser rewrote it', [false, false, false],
       [prefs.credentials_enable_service, prefs.profile?.password_manager_enabled, prefs.autofill?.profile_enabled]);
    is('no secret is in any answer the ghost was given', [], SECRETS.filter(s => m.out().includes(s)));
    is('… nor on the tool\'s stderr', [], SECRETS.filter(s => m.err().includes(s)));
    is('… nor in anything the check was asked', [], SECRETS.filter(s => JSON.stringify(asked).includes(s)));
    is('… nor anywhere in the profile it left', [], holding(profile, [PASS, USER, CODE]));
    is('the tool wrote nothing to stderr', '', m.err());

    // ── run 2: shown to the owner, through a stand-in launcher ──
    const sdir = path.join(tmp, 'stand-in');
    const app = path.join(sdir, 'Stand-in.app');
    const exe = path.join(app, 'Contents', 'MacOS', 'stand-in');
    const launches = path.join(sdir, 'launches'), opens = path.join(sdir, 'opens');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    // Records its arguments, then runs the real browser, always headless: a window is never opened.
    fs.writeFileSync(exe, `#!/bin/sh\n{ for a in "$@"; do printf '%s\\037' "$a"; done; printf '\\n'; } >> ${sh(launches)}\ncase " $* " in *" --headless"*) exec ${sh(found.path)} "$@" ;; esac\nexec ${sh(found.path)} "$@" --headless=new\n`, { mode: 0o755 });
    // `open -g -n -a <app> --args …`, as launchd would: recorded, and the app started in a group of its own.
    const openJs = path.join(sdir, 'open.mjs');
    fs.writeFileSync(openJs, `import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(opens)}, a.join('\\x1f') + '\\n');
const app = a[a.indexOf('-a') + 1], rest = a.slice(a.indexOf('--args') + 1);
const d = path.join(app, 'Contents', 'MacOS');
spawn(path.join(d, fs.readdirSync(d)[0]), rest, { detached: true, stdio: 'ignore' }).unref();
`);
    const opener = path.join(sdir, 'open');
    fs.writeFileSync(opener, `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(openJs)} "$@"\n`, { mode: 0o755 });
    const argvs = () => read(launches).split('\n').filter(Boolean).map(l => l.split('\x1f').filter(Boolean));

    const dir2 = ghostDir('amber-otter', 'Amber Otter');
    const state2 = GS.stateDirOf(dir2);
    const profile2 = GS.PROFILE_OF(state2);
    const sock2 = GS.SOCK_OF(state2);
    const m2 = mcp(dir2, serveFile, { GHOSTFLEET_BROWSER: exe, GHOSTFLEET_BROWSER_OPENER: opener, ...(MAC ? {} : { DISPLAY: ':99' }) });
    await m2.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'suite', version: '1' } });
    await m2.call('open', { url: `${site.base}/login` });
    t = await m2.call('tree');
    await m2.call('password', { signin: 'portal', ref: refOf(t.text, /textbox "Password"/), username_ref: refOf(t.text, /textbox "Username"/) });
    await m2.call('click', { ref: refOf(t.text, /button "Sign in"/) });
    t = await m2.call('tree');
    await m2.call('code', { signin: 'portal', ref: refOf(t.text, /textbox "Code"/) });
    await m2.call('key', { key: 'enter', ref: refOf(t.text, /textbox "Code"/) });
    t = await m2.call('tree');
    is('through the stand-in launcher too, the ghost signs in', true, t.text.includes('Signed in as the ghost'));
    const c2 = control(state2);
    const h1 = (await c2.ask({ op: 'state' })).pid;
    const askedBefore = asked.length;
    let s = await c2.ask({ op: 'show', how: 'window' });
    is('show a window: it is shown', [true, 'visible'], [s.ok, s.mode]);
    const st3 = await c2.ask({ op: 'state' });
    const v1 = st3.pid;
    const a2 = argvs()[1] || [];
    is('… by a second launch without --headless, of the same profile', [2, false, true], [argvs().length, a2.some(x => x.startsWith('--headless')), a2.includes(`--user-data-dir=${profile2}`)]);
    if (MAC) {
      const o = read(opens).split('\n').filter(Boolean).map(l => l.split('\x1f'))[0] || [];
      is('… on a Mac through open -g -n -a <app>: behind the others, an instance of its own', ['-g', '-n', '-a', app], o.slice(0, 4));
      is('… and that launch alone takes a port, the system\'s pick, never a pipe', [true, false], [a2.includes('--remote-debugging-port=0'), a2.includes('--remote-debugging-pipe')]);
    } else {
      na('… on a Mac through open -g -n -a <app>', 'a Linux window is started directly on its display');
      is('… on Linux, still over a pipe, on the display', [true, false], [a2.includes('--remote-debugging-pipe'), a2.some(x => x.startsWith('--remote-debugging-port'))]);
    }
    is('… and it is still signed in: the page is the one the ghost was on', ['visible', `${site.base}/inside`, 'Inside'], [st3.mode, st3.url, st3.title]);
    is('… and the headless browser before it is gone', false, alive(h1));
    r = await m2.call('tree');
    is('while the owner has it, a tool does nothing, asks nothing, and says so', [true, GB.OWNER_HAS, askedBefore], [r.error, r.text, asked.length]);
    r = await m2.call('done');
    is('… done too: the owner\'s window is not closed by the ghost', [true, 'visible'], [r.error, (await c2.ask({ op: 'state' })).mode]);
    s = await c2.ask({ op: 'hide' });
    const a3 = argvs()[2] || [];
    is('hide: headless again, by a third launch of the same profile', [true, 'headless', true, true], [s.ok, s.mode, a3.some(x => x.startsWith('--headless')), a3.includes(`--user-data-dir=${profile2}`)]);
    is('… and the window\'s browser is gone', false, alive(v1));
    t = await m2.call('tree');
    is('… and the ghost is still signed in', true, t.text.includes('Signed in as the ghost'));
    s = await c2.ask({ op: 'frames', on: true });
    is('frames are only for the live view', [false, 'not-view'], [s.ok, s.why]);
    const nLaunch = argvs().length;
    s = await c2.ask({ op: 'show', how: 'view' });
    is('show the live view: the browser stays headless, not started again', [true, 'view', nLaunch], [s.ok, s.mode, argvs().length]);
    const c3 = control(state2);
    s = await c3.ask({ op: 'frames', on: true });
    let waited = 0;
    while (!c3.frames.length && waited < 10000) { await sleep(100); waited += 100; }
    const fr = c3.frames[0];
    is('… frames come to the client that asked: a JPEG and its size', [true, true, true],
       [s.ok, !!fr && Buffer.from(fr.frame, 'base64').subarray(0, 2).toString('hex') === 'ffd8', !!fr && fr.w > 0 && fr.h > 0]);
    s = await c3.ask({ op: 'input', kind: 'mouse', type: 'mouseMoved', x: 20, y: 20 });
    is('… the owner\'s mouse and keys go in', [true, true], [s.ok, (await c3.ask({ op: 'input', kind: 'key', key: 'tab' })).ok]);
    r = await m2.call('tree');
    is('… and the ghost\'s tools wait for it to be given back', [true, GB.OWNER_HAS], [r.error, r.text]);
    s = await c2.ask({ op: 'hide' });
    is('hide gives it back', [true, 'headless'], [s.ok, s.mode]);
    r = await m2.call('tabs');
    is('… and the tools work again', false, r.error);
    // The owner closes the shown window: here its browser is ended, as closing its last window ends it.
    s = await c2.ask({ op: 'show', how: 'window' });
    const v2 = (await c2.ask({ op: 'state' })).pid;
    try { process.kill(v2, 'SIGTERM'); } catch {}
    let st4 = {};
    for (let i = 0; i < 100; i++) { st4 = await c2.ask({ op: 'state' }); if (!st4.running) break; await sleep(100); }
    is('the owner closing the window gives it back: headless, and not running', [true, 'headless', false], [s.ok, st4.mode, st4.running]);
    r = await m2.call('tabs');
    is('… and the next call starts it again, and says it had closed', [false, true], [r.error, /had closed/.test(r.text)]);
    const h2 = (await c2.ask({ op: 'state' })).pid;
    c2.close(); c3.close();
    const code2 = await m2.end();
    is('the session\'s end leaves nothing of any of the three launches, no lock, no socket and no token', [0, [], [], [], [], false, false],
       [code2, [h1, v1, v2, h2].filter(alive), ofProfile(profile2), ofGroup(h2), singletons(profile2), there(sock2), there(GS.TOKEN_OF(state2))]);
    is('no secret reached the second session\'s answers or stderr', [], SECRETS.filter(x => m2.out().includes(x) || m2.err().includes(x)));
    if (MAC) na('a window on Linux with no display says so', 'this is a Mac');
    else {
      const dir3 = ghostDir('quiet-tern', 'Quiet Tern');
      const n3 = argvs().length;
      const m3 = mcp(dir3, serveFile, { GHOSTFLEET_BROWSER: exe, DISPLAY: undefined, WAYLAND_DISPLAY: undefined });
      await m3.rpc('initialize', {});
      const c4 = control(GS.stateDirOf(dir3));
      s = await c4.ask({ op: 'show', how: 'window' });
      is('a window on Linux with no display says so, and nothing is launched', [false, 'no-display', n3], [s.ok, s.why, argvs().length]);
      c4.close();
      await m3.end();
    }

    // A FRAME WHOSE TEXT CANNOT BE READ GETS NO PICTURE, as one whose fields cannot be read. No page
    // makes that happen by itself: its text is read in the same isolated world, by the same kind of
    // call, as its fields are, and a sandboxed frame (srcdoc or src) read both. So the engine is run in
    // this process, and the browser's answer to the read of one frame's text (the frame of /reflect) is
    // made an exception, where the browser would give one. The same page with its text read is the
    // positive control.
    {
      const dir4 = ghostDir('still-wren', 'Still Wren');
      const own = (o) => (o.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
      let gb = null;
      gb = new GB.GhostBrowser({
        dir: dir4, ports: [server.address().port],
        check: async () => ({ verdict: 'allow' }),
        signins: async () => ({ signins: [{ id: 'reflect', label: 'Reflect', origin: allowed, code: 'totp' }] }),
        fill: async ({ signin, what, ticket, origin }) => {
          const q = { ticket, what, signin, origin };
          const a = await gb.fillTicket(q);
          return a && a.ok === true ? gb.fillTicket({ ...q, value: REFLECT }) : a;
        },
      });
      try {
        await gb.call('open', { url: `${site.base}/reflect` });
        const t4 = own(await gb.call('tree'));
        const f4 = own(await gb.call('password', { signin: 'reflect', ref: refOf(t4, /textbox "Password"/) }));
        const callOn = gb.callOn.bind(gb);
        let failed = 0;
        gb.callOn = async (sid, method, params = {}) => {
          if (method === 'Runtime.callFunctionOn' && params.executionContextId && /NodeFilter\.SHOW_TEXT/.test(params.functionDeclaration || '')) {
            const fr = [...gb.worlds.entries()].find(([, ctx]) => ctx === params.executionContextId);
            const fid = fr && fr[0].slice(fr[0].indexOf(':') + 1);
            const f = fid && (await gb.frames()).find(x => x.frameId === fid);
            if (f && f.url.endsWith('/reflect/frame')) { failed++; return { exceptionDetails: { text: 'unreadable' } }; }
          }
          return callOn(sid, method, params);
        };
        const no = await gb.call('look', {});
        gb.callOn = callOn;
        const yes = await gb.call('look', {});
        const pic = (o) => (o.content || []).some(c => c.type === 'image');
        is('a frame whose text cannot be read: no picture of the page, and it says why', ['filled', 1, true, false, true],
           [f4, failed, !!no.isError, pic(no), /could not be covered, so no picture was taken/.test(own(no))]);
        is('… and the same page, its text read, has its picture', [false, true], [!!yes.isError, pic(yes)]);
      } finally { await gb.call('done'); }
    }
  } finally {
    await site.close();
  }
}

// ── no browser here, and no server ──────────────────────────────────────────────────────────────
{
  if (!server.listening) await new Promise(r => server.listen(0, '127.0.0.1', r));
  const serveFile = path.join(tmp, 'serve.json');
  fs.writeFileSync(serveFile, JSON.stringify({ port: server.address().port }));
  const empty = path.join(tmp, 'empty-machine');
  fs.mkdirSync(path.join(empty, 'home'), { recursive: true });
  const dir = ghostDir('none-here', 'None Here');
  const m = mcp(dir, serveFile, { GHOSTFLEET_BROWSER_ROOT: empty, HOME: path.join(empty, 'home'), GHOSTFLEET_BROWSER: undefined, PLAYWRIGHT_BROWSERS_PATH: undefined });
  await m.rpc('initialize', {});
  // A name no resolver answers (.example is reserved): a loopback address would be refused before any
  // browser is looked for, and the row would not be asking what it means to.
  const r = await m.call('open', { url: 'http://portal.example/login' });
  is('no browser on the machine: open answers in words what to install, and installs nothing', [true, true, true],
     [r.error, MAC ? /Install Google Chrome/.test(r.text) : /apt install chromium/.test(r.text), /Nothing was installed/.test(r.text)]);
  // Its state folder is the one under the HOME it was started with, not this process's.
  is('… and no profile was made, in its state folder or its own', [false, false],
     [there(GS.PROFILE_OF(GS.stateDirOf(dir, { HOME: path.join(empty, 'home') }))), there(path.join(dir, '.browser', 'profile'))]);
  await m.end();

  const dead = net.createServer();
  await new Promise(res => dead.listen(0, '127.0.0.1', res));
  const deadPort = dead.address().port;
  await new Promise(res => dead.close(res));
  const deadFile = path.join(tmp, 'serve-dead.json');
  fs.writeFileSync(deadFile, JSON.stringify({ port: deadPort }));
  const dir2 = ghostDir('no-server', 'No Server');
  const m2 = mcp(dir2, deadFile);
  await m2.rpc('initialize', {});
  const r2 = await m2.call('open', { url: 'http://127.0.0.1:9/login' });
  is('a server that does not answer is a no: nothing is opened, and it says so', [true, true, false],
     [r2.error, /could not ask/.test(r2.text) && /did not answer/.test(r2.text), there(GS.PROFILE_OF(GS.stateDirOf(dir2)))]);
  await m2.end();
  server.close();
}

process.stdout.write(`${rows.join('\n')}\n`);
try { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exit(0);
