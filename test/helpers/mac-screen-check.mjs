#!/usr/bin/env node
// USE THE SCREEN ON A MAC, without a grant: the real helper (lib/screen/GhostScreenMac.swift), made
// here from its source the way the owner's button makes it, driven through the ghost's own Screen
// (lib/ghost-screen.mjs) against a fake accessibility layer (test/fixtures/screen/mac-fake-app.json,
// GHOSTFLEET_SCREEN_FAKE). The fake writes down everything the helper does to it, so a row can say
// what was set, what was performed, and above all what was NOT: no key or click posted, no pointer
// moved, no app brought forward, while the ghost works in the background.
//
// What this cannot show is that macOS does what the helper asks of a real app: that needs the two
// switches turned on by the owner, which no check may do (docs/ghosts.md, the run on a fixture the
// lead clears). What it does show is the helper's half of the contract: how an Electron app is woken,
// that a press is read back and said, that a pop-up, a right click, a chord or a minimized window
// is never forced in the background, that a password's text is never written down, and that with
// the person's hands the pointer goes back where it was and one Esc stops everything.
//
// Prints one row per line, name \x1f want \x1f got; a row named #NA is a question that does not arise
// on this machine, with why.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { Opener } from '../../lib/screen-open.mjs';
import { markOwner, Watcher } from '../../lib/ghost-watch.mjs';
import { watchOf } from '../../lib/ghosts-model.mjs';
import { Helper, Screen, macBuild, macBuilt, macCommand, refusedWords, macTools, macStatus, macClickRoutes, macKeyable, MAC_ID, PAUSED } from '../../lib/ghost-screen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FAKE = path.join(root, 'test/fixtures/screen/mac-fake-app.json');
const WEB = path.join(root, 'test/fixtures/screen/mac-fake-browser.json');
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));
const words = (r) => (r.content || []).map(c => c.text || '').join(' ');
const done = () => { process.stdout.write(`${rows.join('\n')}\n`); };

// The ways a press is tried on a Mac, which need no helper at all.
is('a click on a button: AXPress, then AXPick; a row of a list is selected first; a tab only pressed',
   [['press', 'pick'], ['select', 'press'], ['press']], [macClickRoutes({ type: 'Button' }), macClickRoutes({ type: 'ListItem' }), macClickRoutes({ type: 'TabItem' })]);
is('a right click is never tried in the background (a menu holds the mouse), and a double click only opens an item', [[], ['open'], []],
   [macClickRoutes({ type: 'Button', button: 'right' }), macClickRoutes({ type: 'ListItem', double: true }), macClickRoutes({ type: 'Button', double: true })]);
is('only Enter and Esc are keys a field can be asked for; a letter, a Tab or a chord with Cmd needs the keyboard', [true, true, true, false, false, false],
   [macKeyable('enter'), macKeyable('Return'), macKeyable('esc'), macKeyable('tab'), macKeyable('a'), macKeyable('cmd+a')]);

// WHICH BROWSER AND PROFILE an address is opened in, and with what command: a home folder made here,
// never the person's. Each profile has what a real one has beside its name, and none of it may be said.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-mac-open-')));
const profiles = (data, cache) => { const d = path.join(home, 'Library/Application Support', data); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'Local State'), JSON.stringify({ profile: { info_cache: cache } })); };
const person = (name, user_name) => ({ name, user_name, gaia_name: 'Steady Heron Whole Name', last_downloaded_gaia_picture_url_with_size: 'https://pictures.example/1' });
profiles('Google/Chrome', { Default: person('Work', 'steady.heron@acme.example'), 'Profile 1': person('steady.heron@toolbox.example', 'steady.heron@toolbox.example'), '../../Evil': person('Evil', '') });
for (const a of ['Google Chrome', 'Brave Browser']) fs.mkdirSync(path.join(home, 'Applications', `${a}.app`), { recursive: true });
const KEEP = path.join(home, 'ghost/.screen/browser.json');
const opener = (o = {}) => new Opener({ home, keep: KEEP, apps: [path.join(home, 'Applications')], alive: () => 4242, ...o });
{
  const o = opener();
  const all = o.choose({});
  is('two browser profiles: neither is chosen, and the ghost is given the list to ask the person once', [true, true, true, false],
     [!all.one, /Chrome profile "Work" \(acme\.example\)/.test(all.text), /Ask the person once/.test(all.text), fs.existsSync(KEEP)]);
  is('… by name and the account\'s domain only: no address whole, no other name, no picture, and no folder a browser would not have made', [],
     ['steady.heron', 'Whole Name', 'pictures.example', 'Evil', '@'].filter(x => JSON.stringify([all, o.profiles().map(({ profile, domain }) => [profile, domain])]).includes(x)));
  const one = o.choose({ browser: 'chrome', profile: 'work' }).one;
  is('a profile is taken by its name, and a name nobody has is answered with the list', ['Default', true], [one?.dir, /no profile is called that/.test(o.choose({ profile: 'Home' }).text)]);
  o.remember(one);
  is('… and once said it is kept: the next address asks nobody', 'Default', opener().choose({}).one?.dir);
  const url = 'https://acme.example/intake?a=1&b=$(x)';
  is('an address goes to the running browser by its own command, as arguments and never a shell, in a new window of that profile',
     { file: path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), args: ['--profile-directory=Default', '--new-window', url] }, o.command(one, url));
  const cold = opener({ alive: () => 0 }).command(one, url);
  is('… and one that is not running is started behind the person\'s windows (open -g)', ['/usr/bin/open', '-g', url], [cold.file, cold.args[0], cold.args.at(-1)]);
  fs.rmSync(path.dirname(KEEP), { recursive: true, force: true });
}

const NAMES = ['the helper is made from its source, signed as the app the switches belong to', 'the helper is its own responsible process',
  'the Mac helper in the background', 'the Mac helper with the person\'s hands'];
if (process.platform !== 'darwin') { for (const n of NAMES) na(n, 'the Mac helper is made with Apple\'s compiler, which only a Mac has'); fs.rmSync(home, { recursive: true, force: true }); done(); process.exit(0); }
if (!macTools()) { for (const n of NAMES) na(n, 'this Mac has no command line tools to make the helper with'); done(); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-mac-screen-')));
const APP = path.join(tmp, 'Ghostfleet Screen.app');
// One log per helper: a helper from the section before can still be writing (its release, as its
// input closes) after the next section has started, and a shared log would put that in the wrong row.
let LOG = '', logs = 0;
try {
  const b = macBuild({ app: APP });
  // codesign -dv writes what it found to stderr.
  let ident = '';
  try { ident = execFileSync('/bin/sh', ['-c', '/usr/bin/codesign -dv "$1" 2>&1', 'sh', APP], { encoding: 'utf8' }); } catch (e) { ident = String(e.stdout || ''); }
  const plist = fs.readFileSync(path.join(APP, 'Contents', 'Info.plist'), 'utf8');
  is(NAMES[0], [true, 'current', `Identifier=${MAC_ID}`, true, true],
     [b.ok, macBuilt(APP), /Identifier=\S+/.exec(ident)?.[0] || ident.slice(0, 200), /<key>LSUIElement<\/key><true\/>/.test(plist), /<string>dev\.ghostfleet\.screen<\/string>/.test(plist)]);
  // WHICH PROGRAM macOS ASKS ABOUT. Started by node, which a terminal started, the helper would be
  // asked about as that terminal, and a switch turned on for it would let every program the terminal
  // starts read the screen. It disclaims its parent and re-starts itself in place, so the program
  // macOS asks about is the helper.
  const st = macStatus(APP);
  is(NAMES[1], [true, true], [st?.disclaimed === true, st?.responsible === st?.self && /Ghostfleet Screen\.app\/Contents\/MacOS\/ghost-screen$/.test(st?.self || '')]);
  is('a Mac with neither switch on says so for each (this check runs with none)', ['boolean', 'boolean'], [typeof st?.accessibility, typeof st?.recording]);
} catch (e) {
  is(NAMES[0], true, `failed: ${e.message}`);
  fs.rmSync(tmp, { recursive: true, force: true }); done(); process.exit(0);
}

const ev = () => fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const bundles = () => Object.fromEntries((JSON.parse(fs.readFileSync(process.env.GHOSTFLEET_SCREEN_FAKE, 'utf8')).apps || []).map(a => [a.pid, a.bundle]));
const posted = (list) => list.filter(e => e.ev === 'post' || e.ev === 'warp' || e.ev === 'activate');
function start(env = {}) {
  LOG = path.join(tmp, `fake-${++logs}.log`);
  fs.writeFileSync(LOG, '');
  Object.assign(process.env, { GHOSTFLEET_SCREEN_FAKE: FAKE, GHOSTFLEET_SCREEN_FAKE_LOG: LOG, ...env });
  // Started the way the ghost's tool starts it: through the launcher, which becomes the helper.
  const helper = new Helper({ ...macCommand(APP, ['--serve']), cwd: undefined });
  const asked = [];
  let hands = { verdict: 'hold', reason: 'HELD: hands. Ask the owner.' };
  const check = async (req) => {
    asked.push(req);
    if (req.did) return { verdict: 'allow' };
    // As the server answers it on a Mac with both switches off.
    if (req.refused) return { verdict: 'deny', reason: refusedWords(req.refused, { built: 'current', accessibility: false, recording: false }) };
    return req.action === 'hands' ? hands : { verdict: 'allow' };
  };
  // The stand-in Mac is signed in; whether this runner's own console is ours is another question
  // (test/helpers/ghost-screen-check.mjs asks it), and a runner may have nobody at its screen, or its screen locked (macLocked).
  // Which app a process is, macOS would say; these processes are the fixture's, so it says it.
  const s = new Screen({ helper, check, name: 'Steady Heron', signedIn: () => true, locked: () => false, apps: async (pids) => new Map(pids.map(p => [p, { id: bundles()[p] || 'com.example.other', path: '' }])) });
  return { s, helper, asked, setHands: (h) => { hands = h; } };
}
const dids = (asked) => asked.filter(a => a.did).map(a => a.did);
const lastDid = (asked) => dids(asked).at(-1) || null;

{
  const { s, helper, asked } = start();
  const w = await s.call('windows', {});
  is('it lists the windows of every app, minimized ones too, with the one in front', [true, true, true, true],
     [/Acme Chat/.test(words(w)), /Toolbox — Settings/.test(words(w)), /Log/.test(words(w)), /Notes/.test(words(w))]);
  is('… and is a Mac\'s helper', true, s.mac);

  // AN ELECTRON APP shows nothing inside its window until it is told someone is reading it.
  const t = await s.call('tree', { window: 'Acme Chat' });
  const e0 = ev();
  is('an Electron app\'s window is read after it is asked for its insides (AXManualAccessibility on the app)', [true, true, true],
     [/Ask anything/.test(words(t)), /Send/.test(words(t)), e0.some(e => e.ev === 'set' && e.attr === 'AXManualAccessibility' && e.value === true)]);
  is('… and a label that repeats its button is not listed twice', 1, (words(t).match(/"Send"/g) || []).length);

  const ty = await s.call('type', { name: 'Ask anything', window: 'Acme Chat', text: 'what is acme-api?' });
  is('typing goes in at the field\'s caret, in the background', [true, { way: 'background', route: 'accessibility', how: 'AXSelectedText', effect: 'done' }],
     [/in the background/.test(words(ty)), lastDid(asked)]);
  const c = await s.call('click', { name: 'Send', window: 'Acme Chat' });
  is('a button is pressed in the background, and the audit says by AXPress', [true, { way: 'background', route: 'accessibility', how: 'AXPress', effect: 'done' }],
     [/in the background, by accessibility AXPress\./.test(words(c)), lastDid(asked)]);
  const t2 = await s.call('tree', { window: 'Acme Chat' });
  const promptLine = words(t2).split('\n').find(l => l.includes('"Ask anything"')) || '';
  is('… and what it did can be read back: the reply is in the window, and the field is empty again', [true, true, false],
     [/Acme: you asked about what is acme-api\?/.test(words(t2)), promptLine !== '', /value "/.test(promptLine)]);
  // ENTER is the field's own AXConfirm only where the field offers it. The chat's prompt does not
  // (a web text area seldom does), so Enter there is the person's keyboard or nothing: the text still
  // goes in in the background, and the owner is asked for the key.
  asked.splice(0);
  const en = await s.call('type', { name: 'Ask anything', window: 'Acme Chat', text: 'and acme-web?', keys: ['enter'] });
  is('Enter on a field that offers no AXConfirm is not forced: the text goes in, and the owner is asked for the key', [true, 'AXSelectedText', 'hands', false],
     [/it offers no AXConfirm/.test(words(en)), dids(asked)[0]?.how, asked.filter(a => !a.did).at(-1)?.action, ev().some(e => e.ev === 'perform' && e.action === 'AXConfirm')]);

  // NEVER FORCED IN THE BACKGROUND, each for its own reason, and each says it.
  asked.splice(0);
  const m = await s.call('click', { name: 'Model', window: 'Acme Chat' });
  is('a pop-up button is not pressed in the background (its menu would hold the mouse): the owner is asked for the person\'s hands', [true, 'hands', false],
     [/menu/i.test(words(m)), asked.filter(a => !a.did).at(-1)?.action, ev().some(e => e.ev === 'perform' && e.node === 'model')]);
  asked.splice(0);
  const rc = await s.call('click', { name: 'Search the web', window: 'Acme Chat', button: 'right' });
  is('a right click is not tried in the background at all, and says why', [true, 'hands'], [/a right click opens a menu/.test(words(rc)), asked.filter(a => !a.did).at(-1)?.action]);
  asked.splice(0);
  const k = await s.call('type', { name: 'Ask anything', window: 'Acme Chat', keys: ['cmd+a'] });
  is('a key with Cmd needs the keyboard, and says so', [true, 'hands'], [/cmd\+a cannot be pressed in the background on a Mac/.test(words(k)), asked.filter(a => !a.did).at(-1)?.action]);

  // A PASSWORD's text is set and never written down, here or in what the server is asked.
  const pw = 'hunter2-not-a-real-key';
  asked.splice(0);
  await s.call('type', { name: 'API key', window: 'Acme Chat', text: pw });
  const keyEv = ev().filter(e => e.ev === 'set' && e.node === 'key');
  is('a password field is typed into in the background, and only its length is ever written down', [true, pw.length, false, false],
     [keyEv.length > 0, keyEv.at(-1)?.length, fs.readFileSync(LOG, 'utf8').includes(pw), JSON.stringify(asked).includes(pw)]);

  // A NATIVE APP: a row is selected, a button that does nothing readable is said to be unclear.
  const row = await s.call('click', { name: 'acme-api', window: 'Settings' });
  is('a row of a table is selected in the background (AXSelected), not pressed', [true, 'AXSelected'],
     [/in the background/.test(words(row)), lastDid(asked)?.how]);
  asked.splice(0);
  const ap = await s.call('click', { name: 'Apply', window: 'Settings' });
  is('a press that changed nothing readable stops and asks the ghost to look; it is not tried another way', [true, 'unclear', 1],
     [/nothingHappened: true/.test(words(ap)), lastDid(asked)?.effect, ev().filter(e => e.ev === 'perform' && e.node === 'apply').length]);

  // A MINIMIZED WINDOW cannot be opened on a Mac without bringing it forward, so it is left.
  const f = await s.call('focus', { window: 'Log' });
  const lk = await s.call('look', { window: 'Log' });
  is('a minimized window is left minimized, and the ghost is told why; look says it cannot see it', [true, true, false],
     [/left as it is/.test(words(f)), lk.isError === true && /minimized/i.test(words(lk)), ev().some(e => e.ev === 'set' && e.attr === 'AXMinimized')]);

  // A BROWSER asks for the older switch, which is given back when the ghost is done.
  const d = await s.call('tree', { window: 'Docs' });
  is('a browser that hides its page is asked with AXEnhancedUserInterface, after AXManualAccessibility did nothing', [true, true],
     [/Read the docs/.test(words(d)), ev().some(e => e.ev === 'set' && e.attr === 'AXEnhancedUserInterface' && e.value === true)]);
  const look = await s.call('look', { window: 'Acme Chat' });
  is('a covered window is pictured on its own', [false, true], [look.isError === true, (look.content || []).some(c => c.type === 'image')]);
  await s.call('done', {});
  is('done gives the browser its switch back (it changes how a browser draws), and leaves the Electron one, which is harmless', [true, false],
     [ev().some(e => e.ev === 'set' && e.attr === 'AXEnhancedUserInterface' && e.value === false), ev().some(e => e.ev === 'set' && e.attr === 'AXManualAccessibility' && e.value === false)]);

  const all = ev();
  is(NAMES[2] + ': not one key or click posted, the pointer never moved, no app brought forward', [0, true],
     [posted(all).length, all.filter(e => e.ev === 'perform' || e.ev === 'set').length > 8]);
  s.close(); helper.close?.();
}
{
  // WITH THE PERSON'S HANDS, allowed once by the owner: a probe first (the event tap must hear the
  // helper's own events before one goes to an app), the click, and the pointer put back.
  const { s, helper, setHands, asked } = start();
  setHands({ verdict: 'allow', by: 'once' });
  const r = await s.call('click', { name: 'Model', window: 'Acme Chat' });
  const p = posted(ev());
  const back = p.filter(x => x.ev === 'warp').at(-1);
  is(NAMES[3] + ': the probe, then the click, then the pointer back where the person left it', [true, 'probe', true, [700, 450]],
     [/with the person's mouse and keyboard \(allowed once by the owner\)/.test(words(r)), p[0]?.kind, p.some(x => x.ev === 'post' && x.kind === 'down'),
      back ? [back.x, back.y] : null]);
  is('… and the audit says whose hands, and who allowed them', { way: 'foreground', by: 'once' }, (({ way, by }) => ({ way, by }))(lastDid(asked) || {}));
  const before = posted(ev()).length;
  await helper.request('simulate', { kind: 'esc' });
  const r2 = await s.call('click', { name: 'Model', window: 'Acme Chat' });
  is('one Esc from the person stops it: the next press is not made, and the ghost is told to stop', [true, before],
     [words(r2).includes(PAUSED.slice(0, 20)) || /paused/.test(words(r2)), posted(ev()).length]);
  s.close(); helper.close?.();
}
{
  // AN ESC, AND A WATCH BEFORE ANY OTHER CALL: the helper still reads the window, hands the Esc over as the
  // screen goes back, and only the owner's word ends it (ghost-esc-check.mjs has who that is).
  const { s, helper, setHands } = start();
  s.dir = path.join(tmp, 'esc-heron');
  s.watcher = { w: null, start: async (a, x) => { const r = await s.watchLook({ id: 'abcdefabcdef', gone: '', appears: '', ...x }, { sure: true, first: true }); return r.fail || r.closed ? { ok: false, text: String(r.fail || 'closed') } : { ok: true, minutes: 30, replaced: false }; }, drop: async () => {} };
  setHands({ verdict: 'allow', by: 'once' });
  await s.call('click', { name: 'Model', window: 'Acme Chat' });
  await helper.request('simulate', { kind: 'esc' });
  const w = await s.call('watch', { window: 'Acme Chat', reason: 'the owner accepts the terms' });
  await new Promise(r => setTimeout(r, 15));
  const n = posted(ev()).length, still = words(await s.call('click', { name: 'Model', window: 'Acme Chat' })) === PAUSED;
  markOwner(s.dir);
  const on = await s.call('click', { name: 'Model', window: 'Acme Chat' });
  is('a watch started right after an Esc: the real helper reads the window, the ghost is told it is still paused, and one word of the owner\'s is enough', [undefined, true, true, true, true],
     [w.isError, /You are still paused/.test(words(w)), still, on.isError !== true, posted(ev()).length > n]);
  s.close(); helper.close?.();
}
{
  // NO EVENT TAP (Accessibility taken away while a ghost had the screen): nothing is posted blind.
  const { s, helper, setHands } = start({ GHOSTFLEET_SCREEN_FAKE_NOTAP: '1' });
  setHands({ verdict: 'allow', by: 'once' });
  const r = await s.call('click', { name: 'Model', window: 'Acme Chat' });
  is('without the event tap that hears Esc, the person\'s hands are never used', [true, 0], [r.isError === true || /could not/.test(words(r)), posted(ev()).length]);
  s.close(); helper.close?.();
  delete process.env.GHOSTFLEET_SCREEN_FAKE_NOTAP;
}
{
  // NO GRANT: the helper says so in words the ghost passes on, and does nothing.
  const nog = path.join(tmp, 'no-grant.json');
  const j = JSON.parse(fs.readFileSync(FAKE, 'utf8')); j.grants = { accessibility: false, recording: false };
  fs.writeFileSync(nog, JSON.stringify(j));
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: nog });
  const r = await s.call('tree', { window: 'Acme Chat' });
  is('… and the server is told which it was refused, so its switches are read again', ['accessibility'], asked.map(a => a.refused));
  is('a Mac that has not let the helper use Accessibility: nothing is read or pressed, and the owner is pointed at the Edit sheet', [true, true, []],
     [r.isError === true, /Edit sheet of this ghost/.test(words(r)), ev().filter(e => e.ev === 'set' || e.ev === 'perform').map(e => `${e.ev} ${e.node} ${e.attr || e.action}`)]);
  s.close(); helper.close?.();
}

{
  // A PASSWORD MANAGER'S WINDOW beside the others (lib/ghost-vaults.mjs): the helper would read it like any.
  const j = JSON.parse(fs.readFileSync(FAKE, 'utf8')), file = path.join(tmp, 'vault.json');
  j.apps.push({ pid: 590, name: '1Password', bundle: 'com.1password.1password', focused: 'find', windows: [{ id: 9900, title: 'Acme Bank sign-in', frame: [100, 100, 600, 400], children: [
    { id: 'copy', role: 'AXButton', title: 'Copy password', frame: [120, 140, 120, 30], actions: ['AXPress'] }, { id: 'find', role: 'AXTextField', description: 'Search', value: '', frame: [120, 180, 200, 24], settable: ['AXValue', 'AXSelectedText'] }] }] });
  fs.writeFileSync(file, JSON.stringify(j));
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: file });
  const bare = await helper.request('tree', { handle: 9900 });
  const l = words(await s.call('windows', {})), n0 = ev().length, got = [];
  for (const [tool, a] of [['look', {}], ['tree', {}], ['focus', {}], ['click', { name: 'Copy password' }], ['type', { name: 'Search', text: 'acme' }]])
    for (const by of [{ handle: 9900 }, { window: 'Acme Bank' }]) { const r = await s.call(tool, { ...a, ...by }); if (!r.isError || !/never looks inside one/.test(words(r)) || /Copy password|sign-in/.test(words(r))) got.push([tool, by, words(r)]); }
  is('a password manager\'s window, which this helper reads like any other, is refused before it is asked to: nothing is read, pictured, pressed or typed there', [true, [], 0],
     [(bare.elements || []).some(e => e.name === 'Copy password'), got, ev().slice(n0).length]);
  is('… and the list, and what the server is told, say one is there and not its title', [true, false, false],
     [/- handle 9900: a password manager's window/.test(l), /Acme Bank/.test(l), /Acme Bank|Copy password/.test(JSON.stringify(asked))]);
  s.close(); helper.close?.();
  // The same of a page: the helper says its address, and one of a manager's is not read, seen or pressed.
  const web = path.join(tmp, 'vault-page.json');
  fs.writeFileSync(web, fs.readFileSync(WEB, 'utf8').replaceAll('https://acme.example/report', 'https://my.1password.com/app'));
  const w = start({ GHOSTFLEET_SCREEN_FAKE: web }), said = [];
  for (const [tool, a] of [['look', {}], ['tree', {}], ['click', { name: 'Refresh' }]]) said.push(/password manager's page \(1Password\), and a ghost never looks inside one/.test(words(await w.s.call(tool, { ...a, handle: 9102 }))));
  const hid = words(await w.s.call('look', { handle: 9101 })), bars = words(await w.s.call('tree', { handle: 9101 }));
  is('… and so is a browser\'s window whose page is one, by the address the helper gives for it', [[true, true, true], 0, 0],
     [said, ev().filter(e => e.ev === 'capture' || e.ev === 'perform').length, w.asked.filter(q => !('vault' in q) && q.action !== 'tree').length]);
  is('… one that is fully covered says no page, so it is not pictured, and the ghost is told how to go on; its own buttons are read as before', [true, true], [/could not be read, so it could be a password manager's and no picture/.test(hid), /Nothing of that window shows/.test(bars)]);
  w.s.close(); w.helper.close?.();
}

// A WEB PAGE IN THE PERSON'S BROWSER (test/fixtures/screen/mac-fake-browser.json says what was measured
// and how the stand-in does the same).
const NOTES = [0, 25, 1420, 875];   // the person's window in front, with a gap of 20 points beside it
const ALL = [0, 0, 1440, 900];      // … or one that fills the screen
const FLEET = () => ({ ports: [8787], hosts: ['fleet.acme.example'] });
const did = (what) => ev().filter(e => e.ev === what);
const handsAsked = (asked) => asked.filter(a => a.action === 'hands' && !a.did).length;
{
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: WEB });
  s.fleet = FLEET;
  const early = await s.call('click', { name: 'Refresh', window: 'Acme Docs' });
  const d = await s.call('tree', { window: 'Acme Docs' });
  is('a browser window that already shows its page is read as it is: no switch is set', [true, true, 0], [early.isError === true, /Read the docs/.test(words(d)), did('set').length]);

  const t = await s.call('tree', { window: 'Acme Intake' });
  is('a window with NO web area at all is woken, and its page\'s own fields, links and buttons are listed by name', [true, true, true, true],
     [/Edit "Full name"/.test(words(t)), /Button "Submit intake"/.test(words(t)), /Hyperlink "Next step"/.test(words(t)), did('set').some(e => e.attr === 'AXEnhancedUserInterface' && e.value === true)]);
  is('… and the ghost is told which page it is, without the part of an address where a secret rides', [true, false], [/https:\/\/acme\.example\/intake/.test(words(t)), /not-for-a-chat/.test(words(t))]);

  const bar = await s.call('type', { name: 'Address and search bar', window: 'Acme Intake', text: 'docs.acme.example', keys: ['enter'] });
  is('nothing is typed in a browser\'s address bar: the ghost is sent to open, and nobody is asked for the keyboard', [true, true, 0, 0],
     [bar.isError === true, /call open/.test(words(bar)), did('set').filter(e => e.node === 'address').length, handsAsked(asked)]);

  const n = await s.call('type', { name: 'Full name', window: 'Acme Intake', text: 'Steady Heron' });
  is('a field and the words beside it share a name, and the field is the one typed into', [false, 'AXValue', 'done'], [n.isError === true, lastDid(asked)?.how, lastDid(asked)?.effect]);
  await s.call('type', { name: 'Notes', window: 'Acme Intake', text: 'two lines' });
  await s.call('click', { name: 'Submit intake', window: 'Acme Intake' });
  is('a form is sent by its own button, in the background, and the answer can be read back', [true, 0],
     [/sent: Steady Heron \/ two lines/.test(words(await s.call('tree', { window: 'Acme Intake' }))), handsAsked(asked)]);

  // THE PAGE CAN CHANGE between a look and a press.
  await s.call('click', { name: 'Next step', window: 'Acme Intake' });
  const gone = await s.call('click', { name: 'Submit intake', window: 'Acme Intake' });
  is('a page that changed since the ghost read it is not pressed until it is read again', [true, true, 1],
     [gone.isError === true, /https:\/\/acme\.example\/confirm/.test(words(gone)), did('perform').filter(e => e.node === 'submit').length]);
  await s.call('tree', { window: 'Acme Intake' });
  is('… and is pressed once it has been', 2, (await s.call('click', { name: 'Submit intake', window: 'Acme Intake' }), did('perform').filter(e => e.node === 'submit').length));

  // TWO WINDOWS MATCH.
  const two = await s.call('click', { name: 'Refresh', window: 'Acme Report' });
  is('two windows whose titles have the same words: neither is pressed, and both are given with their handles', [true, true, true, 0],
     [two.isError === true, /9102/.test(words(two)), /9103/.test(words(two)), did('perform').filter(e => /^refresh/.test(e.node)).length]);
  await s.call('look', { handle: 9102 });
  const pt = await s.call('click', { x: 10, y: 10, window: 'Acme Report' });
  is('… and a click at a point is held to the same', [true, true, 0], [pt.isError === true, /9103/.test(words(pt)), did('perform').filter(e => /^refresh/.test(e.node)).length]);

  await s.call('tree', { window: 'Fleet' });
  const own = await s.call('click', { name: 'Yes to it', window: 'Fleet' });
  is('this computer\'s own ghostfleet, where the owner answers the ghost, is never pressed', [true, true, 0], [own.isError === true, /own ghostfleet/.test(words(own)), did('perform').filter(e => e.node === 'allow').length]);

  await s.call('done', {});
  is('done gives the switch back, though the browser answered it with an error when it was set', [true, false],
     [did('set').some(e => e.attr === 'AXEnhancedUserInterface' && e.value === false), did('set').some(e => e.attr === 'AXManualAccessibility' && e.value === false)]);
  is('a web page is worked without one key, click or window brought forward', [], posted(ev()));
  s.close(); helper.close?.();
}
{
  // A FIELD THAT CANNOT BE SET, by the real helper's own answers, on a clock of this check's: looked at again
  // for a while and then the owner is asked, once; and when the page draws itself again meanwhile, found by
  // the helper's own tree and resolve. The stand-in goes on answering for an element that was taken out of
  // its window, which a real app does not, so that one answer (`gone`) is given here in its place.
  const j = JSON.parse(fs.readFileSync(WEB, 'utf8'));
  const field = (id, settable) => ({ id, role: 'AXTextField', title: 'Reference', identifier: 'reference', value: '', settable, frame: [230, 420, 300, 24] });
  j.apps[1].windows[0].children[1].children.push(field('ref', []), { id: 'redraw', role: 'AXButton', title: 'Redraw', actions: ['AXPress'], frame: [230, 460, 140, 30],
    on: { AXPress: [{ op: 'remove', id: 'ref' }, { op: 'add', parent: 'intake', node: field('ref-new', ['AXValue']) }] } });
  const file = path.join(tmp, 'redraw.json');
  fs.writeFileSync(file, JSON.stringify(j));
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: file });
  let t = 0, waits = 0, then = async () => {};
  s.now = () => t; s.sleep = async (ms) => { waits++; t += ms; await then(); };
  const type = () => s.call('type', { name: 'Reference', window: 'Acme Intake', text: 'A-1' });
  await s.call('tree', { window: 'Acme Intake' });
  asked.splice(0);
  const r = await type();
  is('a page\'s field that is only read: nothing is set in it, and the owner is asked once, after the wait', [true, ['type', 'hands'], 0, true],
     [/^It could not be done in the background: AXSelectedText \(a page's field takes no text at its caret from outside\), AXValue \(its text cannot be set\)\. HELD/.test(words(r)),
      asked.map(a => a.action), did('set').filter(e => e.node === 'ref').length, t >= 1500 && t <= 2000 && waits > 3]);

  s.memo.clear(); asked.splice(0); t = 0; waits = 0;
  const ask = helper.request.bind(helper);
  const at = await ask('resolve', { name: 'Redraw', window: 'Acme Intake' }), old = await ask('resolve', { name: 'Reference', window: 'Acme Intake' });
  helper.request = async (op, a = {}) => (op === 'bg' && waits > 1 && a.expect === old.target.runtimeId ? { ok: false, error: 'gone', text: 'it is no longer there: look again' } : ask(op, a));
  then = async () => { if (waits === 2) await ask('bg', { route: 'press', expect: at.target.runtimeId, handle: at.window.handle }); };
  const q = await type();
  is('… and one the page replaces during the wait: the text goes into the new one, once, after the guard was asked again, and nobody for the keyboard',
     [false, ['type', 'type'], [['ref-new', 3]], 'AXValue'],
     [q.isError === true, asked.filter(a => !a.did).map(a => a.action), did('set').filter(e => /^ref/.test(e.node)).map(e => [e.node, e.length]), lastDid(asked)?.how]);
  is('… without one key, click or window brought forward', [], posted(ev()));
  s.close(); helper.close?.();
}
{
  // A COVERED WINDOW, which is the person's: never moved, never a reason for their mouse.
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: WEB });
  const t = await s.call('tree', { window: 'Acme Billing' });
  const c = await s.call('click', { name: 'Refresh', window: 'Acme Billing' });
  is('a page that is covered and was never seen: the ghost is told why it cannot be read, and nobody is asked for the mouse', [true, true, true, 0],
     [/looks fully covered/.test(words(t)), c.isError === true, /Never ask for their mouse/.test(words(c)), handsAsked(asked)]);

  await s.call('tree', { window: 'Acme Intake' });
  await helper.request('simulate', { kind: 'cover', handle: 9100, under: [ALL] });
  const typed = () => did('page').filter(e => e.node === 'notes').map(e => e.length);
  const n1 = await s.call('type', { name: 'Notes', window: 'Acme Intake', text: 'two' });
  const n2 = await s.call('type', { name: 'Notes', window: 'Acme Intake', text: 'two', nothingHappened: true });
  is('text put in a covered page goes in once: the page cannot say so, so it is not sent again, and nobody is asked for the keyboard', [[3], true, true, 0],
     [typed(), /Do not send it again/.test(words(n1)), n2.isError === true && /already sent/.test(words(n2)), handsAsked(asked)]);
  await s.call('type', { name: 'Notes', window: 'Acme Intake', text: ' lines' });
  is('… and more text goes on after it, not in its place', [3, 9], typed());
  await helper.request('simulate', { kind: 'cover', handle: 9100, under: [NOTES] });
  is('… and while no part of the window shows, what the page says is still the old text', false, /"two lines"/.test(words(await s.call('tree', { window: 'Acme Intake' }))));
  await helper.request('simulate', { kind: 'cover', handle: 9100, under: [] });
  is('… and once a part of it shows, all of it is there as typed, once', true, /"two lines"/.test(words(await s.call('tree', { window: 'Acme Intake' }))));
  is('the person\'s own window is never moved to be seen', 0, did('set').filter(e => e.attr === 'AXPosition').length);
  s.close(); helper.close?.();
}
{
  // A PAGE WATCHED FOR A STEP OF THE OWNER'S (lib/ghost-watch.mjs), read by the real helper. The clock is
  // this file's, and what the owner does is asked of the helper itself, past the ghost's tools.
  const { s, helper } = start({ GHOSTFLEET_SCREEN_FAKE: WEB });
  const dir = path.join(tmp, 'watch-heron'), told = [], file = path.join(dir, '.ghost.json');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, '{}');
  let t = Date.now(), next = null, there = false;
  const keep = (w) => fs.writeFileSync(file, JSON.stringify(w ? { watch: w } : {}));
  s.now = () => t; s.there = () => there;
  s.watcher = new Watcher({ tool: 'screen', dir, look: (w, o) => s.watchLook(w, o), ended: () => s.watchEnded(), now: () => t,
    timers: { setTimeout: (fn, ms) => (next = { fn, ms }), clearTimeout: () => { next = null; } },
    tell: async (op, b) => { told.push(op === 'fire' ? b.kind : op); if (op !== 'start') { keep(null); return { status: 200, json: {} }; }
      const w = watchOf({ ...b, at: t, until: t + b.minutes * 60000 }); keep(w); return { status: 200, json: { watch: w } }; } });
  const pass = async (ms) => { const end = t + ms; told.length = 0; while (next && t + next.ms <= end) { const n = next; next = null; t += n.ms; await n.fn(); } return [...told]; };
  const theirs = async (name, route, more = {}) => { const at = await helper.request('resolve', { name, handle: 9100 }); return helper.request('bg', { route, expect: at.target?.runtimeId, handle: 9100, ...more }); };
  await s.call('tree', { handle: 9100 });
  const on = await s.call('watch', { handle: 9100, reason: 'the owner sends the form', gone: 'Submit intake' });
  is('a page in a window is watched: answered at once, and the screen is the person\'s again', [false, true, false], [on.isError === true, /end your turn/.test(words(on)), s.taken]);
  const marks = ev().length;
  await theirs('Notes', 'value', { text: 'two lines' });
  await theirs('Submit intake', 'press');
  is('… a filled field and a line of its text that changed: nothing', [], await pass(120000));
  await helper.request('simulate', { kind: 'cover', handle: 9100, under: [ALL] });
  // Covered, a browser goes on saying what the page last said, a step done under the cover included.
  await theirs('Next step', 'press');
  is('… covered whole, and its step done there: nothing for as long as it cannot be seen, and no word that it cannot be read', [], await pass(300000));
  await helper.request('simulate', { kind: 'cover', handle: 9100, under: [] });
  is('… a part of it shows, and it is at its next step: told', ['address'], await pass(60000));
  is('… and not one event was posted, no window moved and no app came forward for it', [], posted(ev().slice(marks)).concat(ev().slice(marks).filter(e => e.ev === 'set' && e.attr === 'AXPosition')));
  // THE PRICE OF IT, the helper's own part: its processor time over many looks at a page.
  await s.call('watch', { handle: 9100, reason: 'the owner sends the form' });
  const cpu = () => execFileSync('ps', ['-o', 'time=', '-p', String(helper.proc.pid)], { encoding: 'utf8' }).trim().split(':').reduce((a, x) => a * 60 + Number(x), 0) * 1000;
  const c0 = cpu(), t0 = Date.now(), N = 200;
  for (let i = 0; i < N; i++) await s.watchLook(s.watcher.w, { sure: true });
  if (process.env.GF_PRICE) process.stderr.write(`one whole look: ${((Date.now() - t0) / N).toFixed(2)} ms, ${((cpu() - c0) / N).toFixed(2)} ms of the helper's CPU (stand-in layer)\n`);
  is('… and one look is cheap: under a tenth of a second', true, (Date.now() - t0) / N < 100);
  s.close(); helper.close?.();
}
{
  // AN ADDRESS, opened by the browser's own command in a window of the ghost's own.
  const { s, helper, asked } = start({ GHOSTFLEET_SCREEN_FAKE: WEB });
  s.fleet = FLEET;
  const ran = [];
  let next = 9200, front = false, extra = false;
  const page = (url, id) => ({ id, title: 'Acme Orders - Chrome', frame: [100, 80, 900, 700], under: extra ? [] : [NOTES], children: [
    { role: 'AXWebArea', title: 'Acme Orders', url, frame: [100, 160, 900, 600], children: [{ id: `order-${id}`, role: 'AXButton', title: 'New order', actions: ['AXPress'], frame: [120, 180, 100, 30] }] }] });
  s.opener = opener({ spawn: (file, args) => {
    ran.push(args);
    const c = new EventEmitter(); c.unref = () => {};
    setImmediate(async () => {
      for (let i = 0; i < (extra ? 2 : 1); i++) await helper.request('simulate', { kind: 'window', pid: 510, front, window: page(args.at(-1), next++) });
      c.emit('spawn');
    });
    return c;
  } });
  const ask1 = await s.call('open', { url: 'https://acme.example/orders?key=not-for-a-chat' });
  is('open with two profiles opens nothing and has the ghost ask which', [true, true, 0], [ask1.isError === true, /Ask the person once/.test(words(ask1)), ran.length]);
  const o1 = await s.call('open', { url: 'https://acme.example/orders?key=not-for-a-chat', profile: 'Work' });
  is('an address is opened without the keyboard: the browser\'s own command, in the profile the person said, in a window of the ghost\'s own', [['--profile-directory=Default', '--new-window', 'https://acme.example/orders?key=not-for-a-chat'], true, [], 0],
     [ran[0], /handle 9200/.test(words(o1)), posted(ev()), handsAsked(asked)]);
  is('… the guard was asked first, by the address without what may be secret in it, and neither it nor the ghost was given that', [['click', 'Open https://acme.example/orders'], false],
     [(({ action, target }) => [action, target?.name])(asked.find(a => !a.did) || {}), /not-for-a-chat/.test(JSON.stringify(asked) + words(o1))]);
  const moved = did('set').filter(e => e.attr === 'AXPosition').length;
  const own = await s.call('tree', { handle: 9200 });
  is('the ghost\'s own window, which came up behind the person\'s, is moved until a strip of it shows, and its page is read', [1, true], [moved, /Button "New order"/.test(words(own))]);
  front = true;
  const o2 = await s.call('open', { url: 'https://acme.example/orders' });
  const st = await helper.request('state');
  is('the profile is kept, so the next address asks nobody; and if the browser took the front, the person\'s window is given back and the ghost says so', [2, 500, true],
     [ran.length, st.front?.pid, /put back in front/.test(words(o2))]);
  front = false; extra = true;
  const o3 = await s.call('open', { url: 'https://acme.example/orders' });
  is('two new windows with that page: which is the ghost\'s cannot be told, so none is taken', [true, true], [o3.isError === true, /could not be told/.test(words(o3))]);
  extra = false;
  const before = ran.length;
  const no = [];
  for (const url of ['file:///etc/hosts', 'javascript:alert(1)', 'acme.example', '--profile-directory=x', 'http://localhost:8787/', 'http://127.0.0.1:3000/', 'https://fleet.acme.example/', 'https://steady:heron@acme.example/']) no.push((await s.call('open', { url })).isError === true);
  is('only a whole web address is opened: not a file, a script, a switch, this computer, its own ghostfleet or one with a password in it', [true, before], [no.every(Boolean), ran.length]);
  asked.splice(0);
  await s.call('open', { url: 'https://acme.example/orders/7?do=delete&key=not-for-a-chat' });
  is('an address whose query says what it does is shown to the guard with that word', ['delete', false], [asked[0]?.target?.help, /not-for-a-chat/.test(JSON.stringify(asked))]);
  s.close(); helper.close?.();
}

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });
done();
process.exit(0);
