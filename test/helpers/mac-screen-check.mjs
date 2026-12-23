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
import { Helper, Screen, macBuild, macBuilt, macCommand, refusedWords, macTools, macStatus, macClickRoutes, macKeyable, MAC_ID, PAUSED } from '../../lib/ghost-screen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FAKE = path.join(root, 'test/fixtures/screen/mac-fake-app.json');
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

const NAMES = ['the helper is made from its source, signed as the app the switches belong to', 'the helper is its own responsible process',
  'the Mac helper in the background', 'the Mac helper with the person\'s hands'];
if (process.platform !== 'darwin') { for (const n of NAMES) na(n, 'the Mac helper is made with Apple\'s compiler, which only a Mac has'); done(); process.exit(0); }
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
  const s = new Screen({ helper, check, name: 'Steady Heron', signedIn: () => true, locked: () => false });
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

fs.rmSync(tmp, { recursive: true, force: true });
done();
process.exit(0);
