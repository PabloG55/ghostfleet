// A PASSKEY FOR THIS COMPUTER'S OWN APP, made in a sheet (bin/fleet-serve.mjs /api/desk-enrol,
// web/passkey.js enrolNow, web/ui/passkey-setup.jsx). The owner's switches take a passkey touched
// now and never local trust (lib/ghosts.mjs PASSKEY_ON), so a person at their own computer with no
// passkey met a toast that sent them to their phone. The switch's refusal now opens a sheet that
// makes one, and the switch then asks for it, for its own purpose, and turns on.
//
// A real fleet-serve on a throwaway HOME with local trust on (no local-trust file), a ghosts folder
// of one ghost, and nobody enrolled. Two halves:
//   THE GATE, over HTTP: the window opens for this computer's own app on local trust, or for an
//     enrolled device with a fresh passkey for this purpose; never for a paired machine or a session
//     token alone. Its code enrols through /api/auth/register's own check, and nothing else does.
//   THE SHEET, in headless Chrome with a CDP virtual authenticator: Use this computer tapped on with
//     no passkey opens the sheet, a closed prompt and a failed one leave it up and say so, the passkey
//     is made, the switch asks for it and is on, and the devices list shows the desk. A browser that
//     has one goes straight to the switch's own passkey. With DESK_ENROL_SHOTS set, every state is
//     shot at 390 and 360 wide, in English and in Spanish.
// Prints one row per line, name \x1f want \x1f got; the browser half is #SKIP with no Chrome.
import './isolated.mjs';
import { reapTmux } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import * as G from '../../lib/ghost-guard.mjs';
import { signedHeaders } from '../../lib/peers.mjs';
import { launch } from '../../lib/browser.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-desk-enrol-')));
reapTmux(tmp);
const US = '\x1f';
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join(US));
const pause = (ms) => new Promise(r => setTimeout(r, ms));
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await pause(100); } };
const SHOTS = process.env.DESK_ENROL_SHOTS || '';

const HOME = path.join(tmp, 'home'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'ghosts');
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'server.log'), CONFIG = path.join(tmp, 'serve.json');
const OTTER = 'amber-otter', NAME = 'Amber Otter';
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
for (const k of ['CLAUDE_CONFIG_DIR', 'GHOSTFLEET_SECRET_KEYCHAIN', 'GHOSTFLEET_CONNECT_DIR']) delete env[k];
Object.assign(env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_MESSAGES_DB: path.join(tmp, 'no-messages.db'), DISABLE_AUTOUPDATER: '1' });
// THE RUNTIME IS A COPY WITH NOTHING THAT STARTS CLAUDE. A throwaway HOME has no Claude signed in, so
// the app offers to sign in on its first load, and that and a ghost's session both go through
// fleet-companion: a real one started a real claude in a tmux pane under this HOME, which outlived
// the run. Here fleet-companion and fleet-stop write down what they were asked and say ok, as in
// test/helpers/ghosts-check.mjs, and the page is told the sign-in was already offered.
const RT = path.join(tmp, 'rt'), RAN = path.join(tmp, 'ran.log');
for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(root, d), path.join(RT, d), { recursive: true });
for (const cmd of ['fleet-companion', 'fleet-stop'])
  fs.writeFileSync(path.join(RT, 'bin', cmd), `#!/bin/sh\nprintf '%s %s\\n' '${cmd}' "$*" >> '${RAN}'\necho 'ok'\n`, { mode: 0o755 });
env.PATH = `${path.join(RT, 'bin')}:${env.PATH}`;
const cli = (...args) => execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const codeIn = (s) => (String(s).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
const conf = () => json(CONFIG) || {};
const clientIds = () => (conf().clients || []).filter(x => !x.revoked).map(x => x.id).sort();
const audit = () => (fs.existsSync(AUDIT) ? fs.readFileSync(AUDIT, 'utf8') : '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
const computerOn = () => !!json(path.join(GH, G.COMPUTER_FILE))?.[OTTER];

let server = null, browser = null;
try {
  for (const d of [CFG, path.join(HOME, '.claude/fleet'), GH]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
  // The app opens on Ghosts, as an owner who chose it has it: no chooser in front of the sheet.
  fs.writeFileSync(path.join(CFG, 'ui-mode'), 'ghosts\n');
  fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  fs.mkdirSync(path.join(GH, OTTER), { recursive: true });
  fs.writeFileSync(path.join(GH, OTTER, '.ghost.json'), JSON.stringify({ slug: OTTER, name: NAME, created: 1797000100, color: 'teal' }));

  const free = net.createServer();
  await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://localhost:${port}`, at = `http://127.0.0.1:${port}`, host = `localhost:${port}`;
  fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], clients: [],
    rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 } }));
  const log = fs.openSync(SLOG, 'w');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', log, log], cwd: tmp });
  fs.closeSync(log);
  // What the desk's browser sends: Host and Origin localhost, and nothing a proxy would add.
  const local = (method, route, body, headers = {}) => request(at, method, route, { body, headers: { host, origin: base, ...headers } });
  if (!await until(async () => (await local('GET', '/healthz')).status === 200, 15000)) throw new Error('the throwaway fleet-serve never answered');

  // ── THE GATE ─────────────────────────────────────────────────────────────────────────────
  const health = await local('GET', '/api/health');
  is('control: a plain local request is local trust, and nobody is enrolled', [200, true, []], [health.status, health.json?.local_trust, clientIds()]);
  const bare = await local('POST', '/api/ghosts/computer', { slug: OTTER, on: true });
  is('local trust and no passkey: Use this computer on is 428 needs passkey, and it stays off', [428, 'passkey', false],
     [bare.status, bare.json?.needs, computerOn()]);
  const stray = new Authenticator({ rpId: 'localhost', origin: base, host });
  const noWindow = await stray.enroll(at, 'AAAAA-AAAAA');
  is('registration with no window open is refused, and nothing is enrolled', [403, []], [noWindow.status, clientIds()]);

  // A paired machine, signing as one does, on behalf of a client of its own.
  fs.writeFileSync(path.join(path.dirname(CONFIG), 'serve-peers.json'), JSON.stringify({ self: 'box',
    peers: [{ id: 'peer1', key: 'vm', label: 'vm', url: 'http://127.0.0.1:9', in: 'k'.repeat(43), out: 'k'.repeat(43), created: 1 }] }));
  const peer = { id: 'peer1', out: 'k'.repeat(43) };
  const paired = await local('POST', '/api/desk-enrol', {}, signedHeaders(peer, { method: 'POST', pathq: '/api/desk-enrol', body: Buffer.from('{}'), onBehalf: 'phone' }));
  is('a paired machine asking to open the window is refused, and no window opens', [403, null], [paired.status, conf().enroll ?? null]);

  const opened = await local('POST', '/api/desk-enrol', {});
  const w = opened.json || {};
  const openRow = audit().filter(r => r.verb === 'enroll_open' && r.result === 'ran').pop() || {};
  is('this computer\'s own app on local trust opens a window: a code, for a desk client of its own, for the window\'s 15 minutes, audited as local',
     [200, true, 'desk', true, 'desk', 'local', '@localhost'],
     [opened.status, !!codeIn(w.code), w.client, w.left > 890 && w.left <= 900, conf().enroll?.id, openRow.confirmed, openRow.client]);
  const wrong = await stray.enroll(at, 'AAAAA-AAAAA');
  is('...a wrong code is refused, nothing is enrolled, and the window stays open', [403, 'wrong', [], 'desk'],
     [wrong.status, wrong.json?.reason, clientIds(), conf().enroll?.id]);
  // The window is closed again for the browser, which opens its own when its sheet does.
  cli('enroll', 'other');
  fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), enroll: null }));

  // ── THE SHEET ────────────────────────────────────────────────────────────────────────────
  try {
    browser = await launch({ width: 390, height: 844, scale: 2, mobile: true, args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
  } catch (e) {
    if (!/no chrome/i.test(String(e && e.message))) throw e;
    rows.push(['#SKIP', 'a passkey for this computer, in a browser', 'no chrome'].join(US));
    browser = null;
  }
  if (browser) {
    const b = browser;
    await b.call('Network.enable');
    await b.call('Network.setBypassServiceWorker', { bypass: true });
    await b.call('Page.enable');
    await b.call('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.setItem('gf.claudeSignin.offered', '1'); } catch {}" });
    await b.call('WebAuthn.enable', { enableUI: false });
    const addKey = async () => (await b.call('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
    const auth = await addKey();
    const creds = async () => (await b.call('WebAuthn.getCredentials', { authenticatorId: auth })).credentials || [];
    // The authenticator's record of the passkey the server holds for the desk (CDP gives ids in base64).
    const held = async (id) => (await creds()).find(x => Buffer.from(x.credentialId, 'base64').toString('base64url') === id) || null;
    const W = { en, es };
    let lang = 'en';
    const word = (k) => W[lang][k];
    const shot = async (state, width) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await pause(450);
      const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, `${state}-${width}-${lang}.png`), Buffer.from(data, 'base64'));
    };
    const widths = async (state) => { for (const [wd, ht] of [[390, 844], [360, 780]]) { await b.viewport(wd, ht); await shot(state, wd); } await b.viewport(390, 844); };
    // The ghost's form, its Ask me first tab, where Use this computer is.
    // A navigate to the address the page is already on only moves its #, so each one carries a query
    // of its own and is a load: the language and the passkey this browser holds are read when it loads.
    let loads = 0;
    const toForm = async () => {
      await b.evaluate(() => { window.__left = 1; });
      await b.call('Page.navigate', { url: `${base}/?load=${++loads}#/ghosts/${OTTER}` });
      if (!await until(() => b.evaluate(() => !window.__left && !!document.querySelector('.ghost-chat .ghost-edit')), 30000)) throw new Error('the ghost\'s page never drew its Edit');
      await b.evaluate(() => document.querySelector('.ghost-chat .ghost-edit').click());
      await until(() => b.evaluate(() => !!document.querySelector('#ghost-tab-guard')), 8000);
      await b.evaluate(() => document.querySelector('#ghost-tab-guard').click());
      return until(() => b.evaluate(() => !!document.querySelector('#ghost-sw-computer')), 8000);
    };
    const switchOn = () => b.evaluate(() => document.querySelector('#ghost-sw-computer')?.checked ?? null);
    const dialog = (title) => b.evaluate((tt) => {
      const d = [...document.querySelectorAll('.modal[role=dialog]')].find(m => m.getAttribute('aria-label') === tt);
      if (!d) return null;
      const now = d.querySelector('.passkey-now');
      return { body: [...d.querySelectorAll('.modal-body > p')].map(p => p.textContent.trim()), said: now ? now.textContent.trim() : null,
               state: now?.dataset.state ?? null, buttons: [...d.querySelectorAll('footer button')].map(x => [x.textContent.trim(), x.disabled]),
               height: Math.round(d.getBoundingClientRect().height) };
    }, title);
    const sheet = () => dialog(word('passkeySetup.title'));
    const press = (label) => b.evaluate((l) => [...document.querySelectorAll('.modal[role=dialog] footer button')].find(x => x.textContent.trim() === l)?.click(), label);
    const toasts = () => b.evaluate(() => document.querySelector('.toasts')?.textContent || '');
    // Tap the switch on, and Turn on in the sheet that asks first.
    const tapOn = async () => {
      await until(async () => (await switchOn()) === false, 8000);
      await b.evaluate(() => document.querySelector('#ghost-sw-computer').click());
      const asks = word('ghosts.computer.title').replace('{name}', NAME);
      if (!await until(() => dialog(asks), 5000)) throw new Error('Use this computer never asked first');
      await press(word('ghosts.computer.yes'));
    };
    const stateIs = (st) => until(async () => (await sheet())?.state === st, 10000);

    // ── no passkey in this browser: the sheet, not the toast ───────────────────────────────
    if (!await toForm()) throw new Error('the form never drew Use this computer');
    await tapOn();
    await stateIs('ready');
    const s0 = await sheet();
    is('local trust and no passkey here: Turn on opens the passkey sheet over the form, ready, its one action and Cancel; the switch stays off',
       [[word('passkeySetup.body').replace('{what}', word('ghosts.computer'))], '', [[word('common.cancel'), false], [word('passkeySetup.make'), false]], false, false, false],
       [s0?.body, s0?.said, s0?.buttons, await switchOn(), computerOn(), (await toasts()).includes(en['ghosts.switchNoPasskey'])]);
    is('...opening it opened a window for a desk client, from this computer\'s own app, and enrolled nobody', ['desk', []],
       [conf().enroll?.id ?? null, clientIds()]);
    await shot('ready', 390);

    // Closed by the person: the authenticator says no to user verification, as a cancelled prompt does.
    await b.call('WebAuthn.setUserVerified', { authenticatorId: auth, isUserVerified: false });
    await press(word('passkeySetup.make'));
    await stateIs('cancelled');
    const s1 = await sheet();
    is('a prompt the person closed: the sheet stays, says so in plain words, nothing is enrolled, and it can be set up again',
       [word('passkeySetup.cancelled'), [[word('common.cancel'), false], [word('passkeySetup.make'), false]], [], 0, s0?.height],
       [s1?.said, (await until(async () => ((await sheet())?.buttons?.[1]?.[1] === false) && (await sheet()).buttons)) || s1?.buttons, clientIds(), (await creds()).length, s1?.height]);
    await b.call('WebAuthn.setUserVerified', { authenticatorId: auth, isUserVerified: true });

    // Failed: the window the sheet holds is replaced, as another code opened at the terminal does,
    // so the server refuses what the prompt made.
    cli('enroll', 'other');
    await press(word('passkeySetup.make'));
    await stateIs('failed');
    const s2 = await sheet();
    is('a passkey the server refused (its window replaced): the sheet stays, says it failed, offers Try again; nothing new is enrolled',
       [word('passkeySetup.failed'), word('passkeySetup.retry'), [], s0?.height],
       [s2?.said, s2?.buttons?.[1]?.[0], clientIds(), s2?.height]);

    await until(async () => (await sheet())?.buttons?.[1]?.[1] === false, 8000);
    await press(word('passkeySetup.retry'));
    await stateIs('done');
    const s3 = await sheet();
    const devices = cli('clients');
    const desk = (conf().clients || []).find(x => x.id === 'desk');
    const mine = await held(desk?.creds?.[0]?.id);
    is('Try again makes it: done, Turn on offered; the server has a desk client with one passkey for localhost, the one this browser holds, and the devices list shows it',
       [word('passkeySetup.done').replace('{what}', word('ghosts.computer')), [[word('common.close'), false], [word('passkeySetup.turnOn'), false]],
        ['desk'], 1, 'localhost', true, true, false],
       [s3?.said, s3?.buttons, clientIds(), desk?.creds?.length ?? 0, desk?.creds?.[0]?.rp_id ?? null, !!mine, /^\s*desk\b/m.test(devices), computerOn()]);
    await shot('done', 390);

    const signs = mine?.signCount ?? -1;
    const ranBefore = audit().filter(r => r.verb === 'ghost_computer' && r.result === 'ran').length;
    await press(word('passkeySetup.turnOn'));
    await until(async () => computerOn() && (await switchOn()) === true, 10000);
    const ran = audit().filter(r => r.verb === 'ghost_computer' && r.result === 'ran');
    is('...Turn on asks the switch again, which signs with that passkey for its own purpose, and Use this computer is on',
       [true, true, true, 1, true, null],
       [computerOn(), await switchOn(), ((await held(desk?.creds?.[0]?.id))?.signCount ?? -1) > signs, ran.length - ranBefore, /: on/.test(ran.pop()?.output || ''), await sheet()]);

    // ── a browser that has a passkey: no sheet, the switch's own passkey ───────────────────
    // Off asks nothing; it goes from the form, as the person turns it off.
    await b.evaluate(() => document.querySelector('#ghost-sw-computer').click());
    await until(async () => !computerOn() && (await switchOn()) === false, 10000);
    const opens = audit().filter(r => r.verb === 'enroll_open').length;
    let sawSheet = false;
    await tapOn();
    await until(async () => { if (await sheet()) sawSheet = true; return computerOn() && (await switchOn()) === true; }, 10000);
    is('a browser that already has its passkey: no setup sheet, no new window, the switch asks it and is on',
       [false, true, opens, ['desk']], [sawSheet, computerOn(), audit().filter(r => r.verb === 'enroll_open').length, clientIds()]);

    // ── every state, at 390 and 360, in English and in Spanish ────────────────────────────
    // The page's own create() is held, refused and let through by a stand-in where a state is
    // only a moment long; the rows above went through the real authenticator.
    if (SHOTS) {
      for (const l of ['en', 'es']) {
        lang = l;
        await local('POST', '/api/ghosts/computer', { slug: OTTER, on: false });
        await until(() => !computerOn());
        await b.evaluate((v) => { for (const k of Object.keys(localStorage)) if (k.startsWith('gf.cred')) localStorage.removeItem(k); localStorage.setItem('gfw.lang', v); }, l);
        await toForm();
        await tapOn();
        await stateIs('ready'); await widths('ready');
        await b.evaluate(() => { navigator.credentials.create = () => new Promise((res, rej) => { window.__held = rej; }); });
        await press(word('passkeySetup.make'));
        await stateIs('waiting'); await widths('waiting');
        await b.evaluate(() => window.__held(new DOMException('closed', 'NotAllowedError')));
        await stateIs('cancelled'); await widths('cancelled');
        await b.evaluate(() => { navigator.credentials.create = () => Promise.reject(new DOMException('broken', 'UnknownError')); });
        await until(async () => (await sheet())?.buttons?.[1]?.[1] === false, 8000);
        await press(word('passkeySetup.make'));
        await stateIs('failed'); await widths('failed');
        await b.evaluate(() => { delete navigator.credentials.create; });
        await until(async () => (await sheet())?.buttons?.[1]?.[1] === false, 8000);
        await press(word('passkeySetup.retry'));
        await stateIs('done'); await widths('done');
        await press(word('common.close'));
        // A browser that cannot make one: its platform authenticator says it is not there, as the
        // page asks it when the sheet opens. (Removing the virtual one instead took Chrome down.)
        await b.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('gf.cred')) localStorage.removeItem(k); });
        await toForm();
        await b.evaluate(() => { window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false); });
        await tapOn();
        if (!await stateIs('unsupported')) throw new Error('the sheet never said this browser cannot make a passkey');
        await widths('unsupported');
        await press(word('common.close'));
      }
      lang = 'en';
    }
    if (SHOTS) is('every state was shot at 390 and 360, in English and in Spanish', 24,
      fs.readdirSync(SHOTS).filter(f => /^(ready|waiting|cancelled|failed|done|unsupported)-(390|360)-(en|es)\.png$/.test(f)).length);
  }

  // ── AWAY FROM LOCAL TRUST: a session token alone is not enough ──────────────────────────
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'off\n');
  const phone = new Authenticator({ rpId: 'localhost', origin: base, host });
  await phone.enroll(at, codeIn(cli('enroll', 'phone')));
  const before = conf().enroll?.code_sha256 ?? null;
  const tokenOnly = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}` });
  const otherPurpose = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}`, 'x-fleet-assertion': JSON.stringify(await phone.fresh(at, 'phone-pair')) });
  is('local trust off: a session token alone is 428 needs passkey, and so is an assertion made for something else; no window opens',
     [428, 'passkey', 428, before], [tokenOnly.status, tokenOnly.json?.needs, otherPurpose.status, conf().enroll?.code_sha256 ?? null]);
  const withKey = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}`, 'x-fleet-assertion': JSON.stringify(await phone.fresh(at, 'desk-enrol')) });
  const keyed = audit().filter(r => r.verb === 'enroll_open' && r.result === 'ran').pop() || {};
  is('...an enrolled device that has just passed its passkey for this opens one, recorded as the opener', [200, true, 'phone', 'passkey:desk-enrol'],
     [withKey.status, !!codeIn(withKey.json?.code), conf().enroll?.by ?? null, keyed.confirmed]);
} catch (e) {
  is('the desk enrolment check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (browser) { try { await browser.close(); } catch {} }
  if (server) { server.kill('SIGTERM'); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); }); }
  if (!process.env.KEEP_DESK_ENROL_CHECK) fs.rmSync(tmp, { recursive: true, force: true });
  else console.error(`kept ${tmp}`);
}
console.log(rows.join('\n'));
