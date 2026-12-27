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
import { reapTmux, rmDir } from './reap.mjs';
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
import { joinCode } from '../../lib/relay/join-code.mjs';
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
const JOIN = joinCode({ url: 'https://relay.example.net', invite: 'a'.repeat(32), client: 'https://app.example.net' });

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
      return { heading: d.querySelector('header h2')?.textContent.trim() ?? null,
               body: [...d.querySelectorAll('.modal-body > p')].map(p => p.textContent.trim()), said: now ? now.textContent.trim() : null,
               state: now?.dataset.state ?? null, buttons: [...d.querySelectorAll('footer button')].map(x => [x.textContent.trim(), x.disabled]),
               height: Math.round(d.getBoundingClientRect().height),
               // From the last sentence to the buttons: the column's gap and the footer's padding.
               blank: d.querySelector('.modal-body > p:last-of-type') && d.querySelector('footer')
                 ? Math.round(d.querySelector('footer').getBoundingClientRect().top - d.querySelector('.modal-body > p:last-of-type').getBoundingClientRect().bottom) : null };
    }, title);
    // Its heading is the setup's until the server says the passkey has to come from another device,
    // and then it says that: Set up a passkey over a sentence saying not here read as a contradiction.
    const sheet = async () => (await dialog(word('passkeySetup.title'))) || dialog(word('passkeySetup.elsewhereTitle'));
    const press = (label) => b.evaluate((l) => [...document.querySelectorAll('.modal[role=dialog] footer button')].find(x => x.textContent.trim() === l)?.click(), label);
    const toasts = () => b.evaluate(() => document.querySelector('.toasts')?.textContent || '');
    // A TAP IS MADE ONCE THE SWITCH TAKES ONE. It shows its new side at once and stays disabled until the
    // server's answer is back in the page, and the server has written the change down before it answers.
    // So "off in the file and off on the screen" is true a moment too early: a tap then is a tap on a
    // disabled switch, which does nothing, and the row said only that nothing asked. Red once on a Linux
    // runner; with that one answer held back a second it is red every time.
    const tapSwitch = async (on) => {
      if (await until(() => b.evaluate((to) => { const s = document.querySelector('#ghost-sw-computer');
        if (!s || s.disabled || s.checked === to) return false; s.click(); return true; }, on), 8000)) return;
      throw new Error(`Use this computer could not be tapped ${on ? 'on' : 'off'}: ${await screen()}`);
    };
    // What there is to see, for a tap that led nowhere.
    const screen = async () => JSON.stringify(await b.evaluate(() => { const s = document.querySelector('#ghost-sw-computer');
      return { switch: s ? `${s.checked ? 'on' : 'off'}${s.disabled ? ', disabled' : ''}` : 'not there',
               sheets: [...document.querySelectorAll('.modal[role=dialog]')].map(m => m.getAttribute('aria-label')), toasts: document.querySelector('.toasts')?.textContent || '' }; }));
    // Tap the switch on, and Turn on in the sheet that asks first.
    const tapOn = async () => {
      await tapSwitch(true);
      const asks = word('ghosts.computer.title').replace('{name}', NAME);
      if (!await until(() => dialog(asks), 5000)) throw new Error(`Use this computer never asked first: ${await screen()}`);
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

    // Failed: the window the sheet holds runs out, so the server refuses what the prompt made. (Not
    // replaced by a code from the terminal: the sheet's next window would then be refused in that
    // code's place, which is a state of its own, below.)
    fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), enroll: { ...conf().enroll, exp: Math.floor(Date.now() / 1000) - 1 } }));
    await press(word('passkeySetup.make'));
    await stateIs('failed');
    const s2 = await sheet();
    is('a passkey the server refused (its window ran out): the sheet stays, says it failed, offers Try again; nothing new is enrolled',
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
    await tapSwitch(false);
    await until(async () => !computerOn() && (await switchOn()) === false, 10000);
    const opens = audit().filter(r => r.verb === 'enroll_open').length;
    let sawSheet = false;
    await tapOn();
    await until(async () => { if (await sheet()) sawSheet = true; return computerOn() && (await switchOn()) === true; }, 10000);
    is('a browser that already has its passkey: no setup sheet, no new window, the switch asks it and is on',
       [false, true, opens, ['desk']], [sawSheet, computerOn(), audit().filter(r => r.verb === 'enroll_open').length, clientIds()]);

    // ── ONCE A PASSKEY IS SET UP, local trust alone opens no window (fleet-serve windowGate) ───
    // This browser forgets its own passkey, as another browser on this computer has none: the desk's
    // passkey sheet, Connect a phone and joining a relay each say where it can be done instead.
    {
    const LONG = 'Work phone from the upstairs office, kept for the night shifts';
    const keys = () => b.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('gf.cred')).map(k => [k, localStorage.getItem(k)])));
    const forget = () => b.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('gf.cred')) localStorage.removeItem(k); });
    const restore = (kv) => b.evaluate((x) => { for (const [k, v] of Object.entries(x)) localStorage.setItem(k, v); }, kv);
    const ownKeys = await keys();
    const setMode = (m) => fs.writeFileSync(path.join(CFG, 'ui-mode'), `${m}\n`);
    // The new states at a desk's width too: there the sheet is a centred dialog.
    const atDesk = async (state) => {
      await b.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await shot(state, 1280);
      await b.viewport(390, 844);
    };
    const three = async (state) => { if (!SHOTS) return; await widths(state); await atDesk(state); };
    const goTo = async (hash, ready, arg) => {
      await b.evaluate(() => { window.__left = 1; });
      await b.call('Page.navigate', { url: `${base}/?load=${++loads}#${hash}` });
      return until(async () => (await b.evaluate(() => !window.__left)) && (await b.evaluate(ready, arg)), 30000);
    };
    const offNow = async () => { await local('POST', '/api/ghosts/computer', { slug: OTTER, on: false }); await until(() => !computerOn()); };
    const ranOpens = () => audit().filter(r => r.verb === 'enroll_open' && r.result === 'ran').length;
    const elsewhere = async () => {
      await offNow(); await forget();
      await toForm(); await tapOn();
      return stateIs('elsewhere');
    };
    const opens0 = ranOpens();
    await elsewhere();
    const e0 = await sheet();
    is('a passkey is set up and this browser holds none: the sheet says to turn the switch on from that device, under a heading that says so; Close is its one button; no window opens, the switch stays off',
       [word('passkeySetup.elsewhereTitle'), [word('passkeySetup.elsewhere').replace('{what}', word('ghosts.computer'))], [[word('common.close'), false]], opens0, ['desk'], false],
       [e0?.heading, e0?.body, e0?.buttons, ranOpens(), clientIds(), computerOn()]);
    await press(word('common.close'));

    // Connect a phone, from Settings (full mode), and joining a relay from the same sheet.
    const pairSheet = () => b.evaluate((tt) => {
      const d = [...document.querySelectorAll('.modal[role=dialog]')].find(m => m.getAttribute('aria-label') === tt);
      if (!d) return null;
      return { said: d.querySelector('.pair-missing')?.textContent.trim() ?? null, cmd: d.querySelector('.pair-cmd code')?.textContent.trim() ?? null,
               err: d.querySelector('#pair-join-err')?.textContent.trim() ?? null, qr: !!d.querySelector('.pair-qr, svg[aria-label]'),
               links: [...d.querySelectorAll('.link-btn')].map(x => x.textContent.trim()), join: !!d.querySelector('.pair-join') };
    }, word('pair.title'));
    const connect = async () => {
      setMode('ghostfleet');
      const label = word('pair.title');
      if (!await goTo('/settings', (l) => [...document.querySelectorAll('.panel button')].some(x => x.textContent.trim() === l), label)) throw new Error('Settings never drew Connect a phone');
      await pause(300);
      await b.evaluate((l) => [...document.querySelectorAll('.panel button')].find(x => x.textContent.trim() === l).click(), label);
      return until(async () => (await pairSheet())?.said, 10000);
    };
    // Joining a relay is refused `enrolled` in the race its words are for: the sheet was raised while
    // no passkey was set up here, and one was set up before Join was pressed. (In the enrolled state
    // itself the sheet offers no other way in, since each takes the same passkey.) The race is
    // staged by setting the passkeys aside in the config while the sheet opens, and putting them back.
    const toJoin = async () => {
      const anywhere = word('pair.anywhere');
      const kept = conf();
      fs.writeFileSync(CONFIG, JSON.stringify({ ...kept, clients: [] }));
      const label = word('pair.title');
      if (!await goTo('/settings', (l) => [...document.querySelectorAll('.panel button')].some(x => x.textContent.trim() === l), label)) return false;
      await pause(300);
      await b.evaluate((l) => [...document.querySelectorAll('.panel button')].find(x => x.textContent.trim() === l).click(), label);
      const way = () => b.evaluate((l) => [...document.querySelectorAll('.modal[role=dialog] button')].find(x => x.textContent.trim() === l) || null, anywhere);
      const offered = await until(async () => !!(await way()), 8000);
      fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), clients: kept.clients, enroll: kept.enroll ?? null }));
      if (!offered) return false;
      await b.evaluate((l) => [...document.querySelectorAll('.modal[role=dialog] button')].find(x => x.textContent.trim() === l).click(), anywhere);
      if (!await until(async () => (await pairSheet())?.join, 8000)) return false;
      await b.evaluate((code) => {
        const f = document.querySelector('.pair-join textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, code);
        f.dispatchEvent(new Event('input', { bubbles: true }));
      }, JOIN);
      await pause(150);
      await b.evaluate(() => document.querySelector('.pair-join').requestSubmit());
      return until(async () => (await pairSheet())?.err, 10000);
    };
    const closeTop = () => b.evaluate(() => [...document.querySelectorAll('.modal[role=dialog] header .x')].pop()?.click());
    // A key for texts, from Settings → SMS codes, in a browser with no passkey of its own once one is
    // set up: the server's 428 (fleet-serve gateWindow, 'sms-token') opens the setup sheet, which
    // cannot open a desk window either and says where the key is made instead.
    const doors = async () => ((await local('POST', '/api/ghosts/sms', {})).json?.tokens || []).length;
    const deskCredOf = () => (conf().clients || []).find(x => x.id === 'desk')?.creds?.[0]?.id;
    const toKey = async () => {
      const smsTitle = word('ghosts.sms.title');
      if (!await goTo('/settings/sms', (tt) => !!document.querySelector(`.modal[role=dialog][aria-label="${tt}"] .ghost-sms-make`), smsTitle)) return false;
      await pause(300);
      await b.evaluate(() => document.querySelector('.ghost-sms-make').click());
      return stateIs('elsewhere');
    };
    // The setup sheet is over SMS codes, whose own footer may say Close too: the top one is pressed.
    const pressTop = (label) => b.evaluate((l) => [...document.querySelectorAll('.modal[role=dialog] footer button')].filter(x => x.textContent.trim() === l).pop()?.click(), label);
    // The terminal's command is behind "Do it on this computer instead", never in the sentence: a
    // sheet of its own, drawn inside the one it was opened from.
    const behind = async (scope) => {
      const label = word('pair.doHow');
      await b.evaluate(([s, l]) => [...document.querySelectorAll(s)].find(x => x.textContent.trim() === l)?.click(), [`${scope} button`, label]);
      return until(() => b.evaluate((tt) => [...document.querySelectorAll('.modal[role=dialog]')].find(m => m.getAttribute('aria-label') === tt)
        ?.querySelector('.pair-cmd code')?.textContent.trim() || null, label), 5000);
    };
    const windowBefore = conf().enroll || null;
    await connect();
    const c0 = await pairSheet();
    const c0cmd = await behind('.modal[role=dialog]');
    is('Connect a phone, in a browser with no passkey of its own once one is set up: it says to connect it from that device, no command in it, no QR, no window; the terminal\'s command is behind a button',
       [word('pair.enrolled'), null, false, windowBefore, ['desk'], true],
       [c0?.said, c0?.cmd, c0?.qr, conf().enroll || null, clientIds(), /^fleet-serve enroll phone/.test(c0cmd || '')]);
    is('...and it offers no other way in under that sentence: the relay\'s QR and joining one take the same passkey', [], c0?.links);
    await closeTop();
    await closeTop();
    const joined = await toJoin();
    const j0 = await pairSheet();
    const j0cmd = await behind('.pair-join');
    is('...and joining a relay, from a sheet raised before a passkey was set up here, says the same in words, its command behind the same button; this computer joins nothing',
       [true, word('pair.join.err.enrolled'), null, 'fleet-serve relay join <join-code>', false, []],
       [!!joined, j0?.err, j0?.cmd, j0cmd, !!json(path.join(CFG, 'relay.json')), j0?.links]);
    await closeTop();
    await closeTop();
    const doors0 = await doors(), opensK = ranOpens();
    const keyed = await toKey();
    const k0 = await sheet();
    is('a key for texts, in a browser with no passkey of its own once one is set up: the setup sheet says to make it from that device, in the key\'s words; no key, no window',
       [true, word('passkeySetup.elsewhereTitle'), [word('passkeySetup.key.elsewhere')], [[word('common.close'), false]], doors0, opensK],
       [!!keyed, k0?.heading, k0?.body, k0?.buttons, await doors(), ranOpens()]);
    // Elsewhere says it all in its sentence, so the line under it keeps no room above Close.
    const tight = (x) => (!x ? 'no sheet' : x.blank != null && x.blank <= 20 ? 'at most 20px' : `${x.blank}px`);
    is('...and nothing stands between that sentence and Close, here or in a switch\'s: no blank room for a line it will not say',
       ['at most 20px', 'at most 20px'], [tight(e0), tight(k0)]);
    await pressTop(word('common.close'));
    setMode('ghosts');
    await restore(ownKeys);
    // With its own passkey back, this browser makes the key itself: touched for 'sms-token' inside
    // the tap, the key shown once in its sheet, and the row says which passkey let it.
    {
      const smsTitle = word('ghosts.sms.title');
      const doorsB = await doors(), signsB = (await held(deskCredOf()))?.signCount ?? -1;
      await goTo('/settings/sms', (tt) => !!document.querySelector(`.modal[role=dialog][aria-label="${tt}"] .ghost-sms-make`), smsTitle);
      await pause(300);
      await b.evaluate(() => document.querySelector('.ghost-sms-make').click());
      const shown = await until(() => b.evaluate(() => !!document.querySelector('.ghost-sms-token')), 10000);
      const krow = audit().filter(r => r.verb === 'ghost_sms_token').pop() || {};
      is('...and a browser with its own passkey makes the key itself: touched for sms-token in the tap, the key shown, audited passkey:sms-token',
         [true, doorsB + 1, 'passkey:sms-token', true], [!!shown, await doors(), krow.confirmed ?? null, ((await held(deskCredOf()))?.signCount ?? -1) > signsB]);
    }

    // ── A NEW PASSKEY, TOLD TO THIS COMPUTER (fleet-serve enrolNotice, web/ui/enrol-notice.jsx) ──
    const noticeSheet = () => b.evaluate((tt) => {
      const d = [...document.querySelectorAll('.modal[role=dialog]')].find(m => m.getAttribute('aria-label') === tt);
      if (!d) return null;
      const bs = [...d.querySelectorAll('footer button')];
      const now = d.querySelector('.passkey-now');
      const box = (x) => x.getBoundingClientRect();
      return { facts: [...d.querySelectorAll('.notice-facts dd')].map(x => x.textContent.trim()), state: now?.dataset.state ?? null, said: now?.textContent.trim() ?? null,
               buttons: bs.map(x => [x.textContent.trim(), x.disabled]),
               // The space from the last fact to the answers: the column's gap and the footer's padding.
               blank: d.querySelector('.notice-facts') && d.querySelector('footer')
                 ? Math.round(box(d.querySelector('footer')).top - box(d.querySelector('.notice-facts')).bottom) : null,
               same: bs.length === 2 && bs[0].className === bs[1].className
                 && Math.abs(box(bs[0]).width - box(bs[1]).width) <= 1 && Math.abs(box(bs[0]).height - box(bs[1]).height) <= 1 };
    }, word('notice.title'));
    const noticeUp = async () => {
      if (!await goTo(`/ghosts/${OTTER}`, () => !!document.querySelector('.ghost-chat'))) throw new Error('the ghost\'s page never drew');
      return until(() => noticeSheet(), 10000);
    };
    // As a reader would, once the notice takes an answer (web/ui/ui.jsx useStill): what it does before is
    // sheets-wait-check.mjs's to ask.
    const pressIn = (label) => until(() => b.evaluate((l) => {
      const n = [...document.querySelectorAll('.modal[role=dialog] footer button')].find(x => x.textContent.trim() === l && x.getAttribute('aria-disabled') !== 'true');
      n?.click(); return !!n;
    }, label));
    const deskCred = () => (conf().clients || []).find(x => x.id === 'desk')?.creds?.[0]?.id;
    const phone2 = new Authenticator({ rpId: 'localhost', origin: base, host });
    await phone2.enroll(at, codeIn(cli('enroll', 'phone-2')));
    await noticeUp();
    const n0 = await noticeSheet();
    is('a passkey added at the terminal is told to this computer when it opens: the device, when, how, and two answers of equal weight',
       [[`phone-2 · ${word('notice.kind.phone')}`, true, word('notice.how.terminal')], [[word('notice.mine'), false], [word('notice.remove'), false]], true],
       [[n0?.facts?.[0], !!n0?.facts?.[1], n0?.facts?.[2]], n0?.buttons, n0?.same]);
    // Before any answer the line under the facts says nothing, so it keeps no room: the column's
    // 14px gap and the footer's 6px are all that is between the How row and the answers.
    is('...and before any answer nothing stands between the facts and the answers: no blank room for a sentence not yet said',
       'at most 20px', n0?.blank != null && n0.blank <= 20 ? 'at most 20px' : `${n0?.blank}px`);
    const noticeSigns = (await held(deskCred()))?.signCount ?? -1;
    await pressIn(word('notice.mine'));
    await until(async () => (await noticeSheet())?.state === 'mine', 10000);
    const n1 = await noticeSheet();
    const nrow = audit().filter(r => r.verb === 'enroll_notice').pop() || {};
    is('"That was me": this browser\'s passkey is touched for it, the notice is gone for every device, the phone stays, and Close is what is left',
       [word('notice.said.mine'), 0, ['desk', 'phone-2'], 'passkey:enrolment notice', 'desk', true, [[word('common.close'), false]]],
       [n1?.said, (conf().notices || []).length, clientIds(), nrow.confirmed ?? null, nrow.client ?? null,
        ((await held(deskCred()))?.signCount ?? -1) > noticeSigns, n1?.buttons]);
    await pressIn(word('common.close'));
    const laptop = new Authenticator({ rpId: 'localhost', origin: base, host });
    await laptop.enroll(at, codeIn(cli('enroll', 'laptop')));
    await noticeUp();
    await pressIn(word('notice.remove'));
    await until(async () => (await noticeSheet())?.state === 'remove', 10000);
    const n2 = await noticeSheet();
    is('"Remove it": the laptop is revoked, as the terminal revokes it, and the sheet says it can\'t sign in any more',
       [word('notice.said.remove').replace('{name}', 'laptop'), ['desk', 'phone-2'], 0], [n2?.said, clientIds(), (conf().notices || []).length]);
    await pressIn(word('common.close'));

    if (SHOTS) {
      for (const l of ['en', 'es']) {
        lang = l;
        await b.evaluate((v) => localStorage.setItem('gfw.lang', v), l);
        const at0 = Math.floor(Date.now() / 1000);
        for (const [state, n] of [['notice', { name: 'phone-2', kind: 'phone', how: 'pair' }], ['notice-long', { name: LONG, kind: 'phone', how: 'relay' }],
                                  ['notice-computer', { name: 'laptop', kind: 'computer', how: 'desk' }]]) {
          fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), notices: [{ id: `shot-${state}`, client: 'phone-2', cred: 'zzzzzzzzzzzz', at: at0 - 240, ...n }] }));
          if (!await noticeUp()) throw new Error(`the ${state} notice never showed`);
          await three(state);
        }
        fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), notices: [] }));
        if (!await elsewhere()) throw new Error('the sheet never said elsewhere');
        await three('elsewhere');
        await press(word('common.close'));
        await connect(); await three('connect-enrolled');
        await behind('.modal[role=dialog]'); await three('connect-enrolled-how');
        await closeTop(); await closeTop();
        await toJoin(); await three('join-enrolled');
        await behind('.pair-join'); await three('join-enrolled-how');
        await closeTop();
        await closeTop();
        if (!await toKey()) throw new Error('the key for texts never said elsewhere');
        await three('sms-elsewhere');
        await pressTop(word('common.close'));
        setMode('ghosts');
        await restore(ownKeys);
      }
      lang = 'en';
      await b.evaluate(() => localStorage.setItem('gfw.lang', 'en'));
    }

    // ── A DESK WINDOW NEVER TAKES A PHONE'S PLACE (fleet-serve /api/desk-enrol's 409) ──────────
    // On an install with no passkey again, a code the terminal opened for a phone is open.
    for (const id of clientIds()) cli('revoke', id);
    fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), enroll: null }));
    cli('enroll', 'phone-7');
    const win0 = conf().enroll;
    await offNow(); await forget();
    await toForm(); await tapOn();
    await stateIs('phoneOpen');
    const o0 = await sheet();
    const win1 = conf().enroll;
    is('a code open for a phone, and Set up a passkey: 409 in words, Try again; the phone\'s window, code and time are as they were, and nobody is enrolled',
       [word('passkeySetup.phoneOpen'), [[word('common.cancel'), false], [word('passkeySetup.retry'), false]], ['phone-7', true], []],
       [o0?.said, (await until(async () => ((await sheet())?.buttons?.[1]?.[1] === false) && (await sheet()).buttons)) || o0?.buttons,
        [win1?.id ?? null, !!win0 && !!win1 && win1.code_sha256 === win0.code_sha256 && win1.exp === win0.exp], clientIds()]);
    if (SHOTS) {
      await press(word('common.cancel'));
      for (const l of ['en', 'es']) {
        lang = l;
        await b.evaluate((v) => localStorage.setItem('gfw.lang', v), l);
        await toForm(); await tapOn();
        if (!await stateIs('phoneOpen')) throw new Error('the sheet never said a phone is being connected');
        await three('phone-open');
        await press(word('common.cancel'));
      }
      lang = 'en';
      await b.evaluate(() => localStorage.setItem('gfw.lang', 'en'));
      await toForm(); await tapOn(); await stateIs('phoneOpen');
    }
    fs.writeFileSync(CONFIG, JSON.stringify({ ...conf(), enroll: null }));
    await until(async () => (await sheet())?.buttons?.[1]?.[1] === false, 8000);
    await press(word('passkeySetup.retry'));
    // (The desk revoked above keeps its id, so this one is the next: desk-2.)
    is('...once that is done, Try again opens the desk\'s own window and the sheet is ready', ['ready', 'desk', true],
       [(await stateIs('ready')) ? 'ready' : (await sheet())?.state ?? null, conf().enroll?.kind ?? null, /^desk(-\d+)?$/.test(conf().enroll?.id || '')]);
    await press(word('common.cancel'));
    }

    // ── every state, at 390 and 360, in English and in Spanish ────────────────────────────
    // The page's own create() is held, refused and let through by a stand-in where a state is
    // only a moment long; the rows above went through the real authenticator.
    if (SHOTS) {
      for (const l of ['en', 'es']) {
        lang = l;
        // Only the first passkey is made on local trust: each language starts from an install with none.
        for (const id of clientIds()) cli('revoke', id);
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
    if (SHOTS) is('every state was shot at 390 and 360, in English and in Spanish, and the new ones at 1280 too', [24, 60],
      [fs.readdirSync(SHOTS).filter(f => /^(ready|waiting|cancelled|failed|done|unsupported)-(390|360)-(en|es)\.png$/.test(f)).length,
       fs.readdirSync(SHOTS).filter(f => /^(notice|notice-long|notice-computer|elsewhere|connect-enrolled|connect-enrolled-how|join-enrolled|join-enrolled-how|sms-elsewhere|phone-open)-(390|360|1280)-(en|es)\.png$/.test(f)).length]);
  }

  // ── AWAY FROM LOCAL TRUST: a session token alone is not enough ──────────────────────────
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'off\n');
  const phone = new Authenticator({ rpId: 'localhost', origin: base, host });
  await phone.enroll(at, codeIn(cli('enroll', 'phone')));
  const before = conf().enroll?.code_sha256 ?? null;
  const tokenOnly = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}` });
  const otherPurpose = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}`, 'x-fleet-assertion': JSON.stringify(await phone.fresh(at, 'phone-pair')) });
  is('local trust off: a session token alone is 428 needs passkey, and an assertion made for something else is 400 purpose; no window opens',
     [428, 'passkey', 400, 'purpose', before], [tokenOnly.status, tokenOnly.json?.needs, otherPurpose.status, otherPurpose.json?.why ?? null, conf().enroll?.code_sha256 ?? null]);
  const withKey = await local('POST', '/api/desk-enrol', {}, { authorization: `Bearer ${phone.token}`, 'x-fleet-assertion': JSON.stringify(await phone.fresh(at, 'desk-enrol')) });
  const keyed = audit().filter(r => r.verb === 'enroll_open' && r.result === 'ran').pop() || {};
  is('...an enrolled device that has just passed its passkey for this opens one, recorded as the opener', [200, true, 'phone', 'passkey:desk-enrol'],
     [withKey.status, !!codeIn(withKey.json?.code), conf().enroll?.by ?? null, keyed.confirmed]);
} catch (e) {
  is('the desk enrolment check ran to the end', 'no error', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  if (browser) { try { await browser.close(); } catch {} }
  if (server) { server.kill('SIGTERM'); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); }); }
  if (!process.env.KEEP_DESK_ENROL_CHECK) rmDir(tmp);
  else console.error(`kept ${tmp}`);
}
console.log(rows.join('\n'));
