#!/usr/bin/env node
// USE A BROWSER, ON REAL FORMS: what a ghost's browser (lib/ghost-browser.mjs) says and does on pages
// shaped like the forms people fill (test/helpers/stub-forms.mjs), with a real headless Chrome or
// Chromium run in this process, and the real guard's own verdict on every call (browserDecide).
//
// What it holds: that `type` says what the field holds after, types a masked date or amount as keys
// when the field took none of it as text, and says nothing of a secret but whether it matches; that a
// radio or a checkbox a page draws on its label is pressed by that label and no other, and its state
// said; that a page of thirty frames, one that never answers or some that come and go, does not hold a
// press, with every frame guarded; that an owner who signs in while the browser is shown leaves the
// ghost signed in on the same page; and that a site that turns the browser away is said, with the
// browser saying what it is; and that a page whose process ended is said to be gone, and not to be empty.
//
// Prints one row per line, name \x1f want \x1f got; #SKIP is a question this machine cannot answer.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as GB from '../../lib/ghost-browser.mjs';
import * as G from '../../lib/ghost-guard.mjs';
import * as M from '../../lib/ghosts-model.mjs';
import { start as portal, reserveStubPorts } from './stub-portal.mjs';
import { memoryMark } from '../../lib/space-room.mjs';

// Its state goes under this run's own HOME, short enough for a control socket's path (see
// ghost-browser-check.mjs, which says why it is spelled as given).
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'gf-')));
const REAL_HOME = os.homedir();
const HOME = path.join(under === os.tmpdir() ? tmp : under, 'h');
fs.mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
await reserveStubPorts();
if (!process.env.GHOSTFLEET_BROWSER) { const f = GB.findBrowser({ home: REAL_HOME }); if (f.ok) process.env.GHOSTFLEET_BROWSER = f.path; }

const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const q = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── whether a field holds what was typed, with no browser ───────────────────────────────────────
is('held as typed: the same, added to what was there, in the field\'s own format, or not',
   ['same', 'added', 'added', 'format', 'format', 'format', 'no', 'no', 'no'],
   [GB.heldAs('', 'a b', 'a\u00a0b'), GB.heldAs('12', '34', '3412'), GB.heldAs('12', '34', '1234'), GB.heldAs('', '5550104477', '(555) 010-4477'),
    GB.heldAs('', '1250.00', '$1,250.00'), GB.heldAs('', '1,250', '1250'), GB.heldAs('', '28202-1234', '28202'), GB.heldAs('', 'x', ''), GB.heldAs('', '-', '')]);
is('… and an amount a hundredth of the one typed is not it, digit for digit though it is', 'no', GB.heldAs('', '1250', '$12.50'));

// ── what a ghost is told ────────────────────────────────────────────────────────────────────────
{
  const g = { name: 'Steady Heron', slug: 'steady-heron', role: 'Runs my day.', about: 'Runs my day' };
  const flat = (s) => s.replace(/\s+/g, ' ');
  const SAID = ['Anything on the web is done in this browser', 'only for when they ask for theirs',
    '`fleet-ghost ask --browser "Sign in to …"`, start a `watch` on that page, then end your turn', 'read the page with `tree` and go on in it',
    'A captcha, "access denied", or a site that says you are blocked: stop there'];
  const on = flat(M.ghostBlock({ ...g, browser: true })), off = flat(M.ghostBlock(g));
  is('told, with Use a browser on: the web is this browser\'s, who signs in where it has no sign-in, and when to stop', SAID.map(() => true), SAID.map(x => on.includes(x)));
  is('… and none of it with it off', SAID.map(() => false), SAID.map(x => off.includes(x)));
  const old = M.claudeMd({ ...g, browser: true }).replace(/Anything on the web[\s\S]*?ask for theirs\.\n/, '');
  const now = flat(M.withBlock(`${old}\n## My notes\n\nKept.\n`, { ...g, browser: true }));
  is('… and a ghost from before has it once its block is written again, as its next start does, its own notes kept', [false, true, true],
     [flat(old).includes(SAID[0]), now.includes(SAID[0]), now.includes('Kept.')]);
}

const found = GB.findBrowser();
if (!found.ok) {
  rows.push(['#SKIP', 'a ghost\'s browser on real forms', 'no browser to run on this machine'].join('\x1f'));
} else {
  const site = await portal({ username: 'u', password: 'p', code: '123456' });
  const dir = path.join(tmp, 'steady-heron');
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug: 'steady-heron', created: 1 }));
  // The guard's own verdict on every call. Going to a page is the one thing answered for the owner
  // here, and `yes` is their Once for whatever comes while it is set.
  const asked = [];
  let yes = false;
  const check = async (r) => {
    asked.push(r);
    if (r.did || r.action === 'open' || yes) return { verdict: 'allow' };
    const d = G.browserDecide(r, {}, { ports: [1] });
    return { verdict: d.verdict, text: d.verdict === 'hold' ? `HELD ${d.acts[0].reasons.join(' ')}` : d.text };
  };
  // The window is shown through a stand-in, as in ghost-browser-check.mjs: the browser, always headless.
  const exe = path.join(tmp, 'S.app/Contents/MacOS/s'), opener = path.join(tmp, 'open'), run = path.join(tmp, 'open.mjs');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, `#!/bin/sh\ncase " $* " in *" --headless"*) exec '${found.path}' "$@" ;; esac\nexec '${found.path}' "$@" --headless=new\n`, { mode: 0o755 });
  fs.writeFileSync(run, 'import { spawn } from \'node:child_process\'; const a = process.argv.slice(2);\n'
    + 'spawn(`${a[a.indexOf(\'-a\') + 1]}/Contents/MacOS/s`, a.slice(a.indexOf(\'--args\') + 1), { detached: true, stdio: \'ignore\' }).unref();\n');
  fs.writeFileSync(opener, `#!/bin/sh\nexec '${process.execPath}' '${run}' "$@"\n`, { mode: 0o755 });
  const gb = new GB.GhostBrowser({ dir, ports: [1], check, signins: async () => ({ signins: [] }), fill: async () => ({ ok: false }), opener,
    env: { ...process.env, GHOSTFLEET_BROWSER: exe, DISPLAY: process.env.DISPLAY || ':0' } });

  const call = async (tool, args = {}) => {
    const t0 = Date.now(), o = await gb.call(tool, args);
    return { ms: Date.now() - t0, error: !!o.isError, picture: (o.content || []).some(c => c.type === 'image'), text: (o.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') };
  };
  let page = '';
  const readPage = async () => { page = (await call('tree')).text; return page; };
  const go = async (p) => { const o = await call('open', { url: `${site.base}${p}` }); await readPage(); return o; };
  const ref = (name, role = '') => { const l = page.split('\n').find(x => new RegExp(`- ${role || '\\S+'} "${q(name)}[^"]*" \\[e`).test(x)); return l ? /\[(e\d+)/.exec(l)[1] : 'none'; };
  const type = (name, text, more = {}) => call('type', { ref: ref(name), text, ...more });
  const click = (name, role) => call('click', { ref: ref(name, role) });
  const holds = (name) => { const l = page.split('\n').find(x => x.includes(`"${name}" [`)); return l ? (/ value "(.*)"$/.exec(l) || [])[1] ?? '' : 'not there'; };
  const heard = (id) => site.forms.keys().filter(k => k.startsWith(`${id} `)).map(k => k.slice(id.length + 1)).filter(k => k !== 'Backspace').join('');

  try {
    // ── 1. typing ───────────────────────────────────────────────────────────────────────────────
    await go('/fields');
    const kept = [await type('Name', 'Acme Bakery'), await type('Notes', 'two\nlines'), await type('Message', 'hello there')];
    is('type into a field, a text area and an editor that keep it: each says it holds what was typed', [[false, true], [false, true], [false, true]],
       kept.map(o => [o.error, /\. It holds what you typed\.$/.test(o.text)]));
    let r = await type('Phone', '5550104477');
    is('type into a phone field that writes it its own way: said, with what it holds', 'Typed 10 characters into textbox "Phone". In its own format, it holds "(555) 010-4477".', r.text);
    r = await type('Total', '34');
    is('type into a field that held something: what it holds with both', 'Typed 2 characters into textbox "Total". With what was there, it holds "3412".', r.text);
    is('… and none of these was typed as keys: text goes in as text where a field takes it', '', heard('name') + heard('notes') + heard('phone') + heard('total'));
    const d = await type('Start date', '12/31/2026'), m = await type('Premium', '1250.00');
    await readPage();
    is('a date and an amount in fields that only take keys: typed key by key, and held', [false, false, '12/31/2026', '$1,250.00'], [d.error, m.error, holds('Start date'), holds('Premium')]);
    is('… every key of them heard by the page, in order', ['12/31/2026', '1250.00'], [heard('date'), heard('money')]);
    r = await type('Start date', '01/02/2027', { replace: true });
    await readPage();
    is('… and replaced the same way', [false, '01/02/2027'], [r.error, holds('Start date')]);
    const b = await type('Birthday', '1990-04-07'), pick = await type('Pickup', '14:30');
    is('a date field and a time field the browser draws: set, and held', [[false, true], [false, true]], [b, pick].map(o => [o.error, /It holds what you typed\./.test(o.text)]));
    r = await type('Birthday', '04/07/1990');
    is('… and a date in another form is refused with the one it takes, the field as it was', [true, true, true],
       [r.error, /takes a date as YYYY-MM-DD/.test(r.text), /It was left as it was/.test(r.text)]);
    r = await type('Zip', '28202-1234');
    is('a field that keeps five characters of ten: an error, with what it holds', [true, true], [r.error, /does not hold what you typed: it holds "28202"\./.test(r.text)]);
    r = await type('Locked', 'x9');
    is('a field that empties itself: an error that says it is empty', [true, true], [r.error, /does not hold what you typed: it is empty\./.test(r.text)]);
    r = await type('Jumpy date', '12/31/2026');
    await readPage();
    is('a page that moves the focus halfway: the keys stop there, it is said, and the other field gets none', [true, true, 'Acme Bakery', ''],
       [r.error, /moved the focus/.test(r.text), holds('Name'), heard('name')]);
    // A secret field: whether it matches, and nothing else. Digits only, which a plain field would be
    // typed again as keys.
    r = await type('Password', '9081726354');
    is('a password field that cuts what was typed: it does not hold it, with no value, no count and no key', [true, 'Typed into textbox "Password", but it does not hold what you typed.', ''],
       [r.error, r.text, heard('pw')]);
    r = await type('Kept password', 'quiet-harbour-71');
    is('… one that keeps it: it holds it, and no more', [false, 'Typed into textbox "Kept password". It holds what you typed.'], [r.error, r.text]);
    r = await type('Password', 'zz');
    is('… and one that held something already: neither is said, since what still fits tells how long it is', [false, true, false],
       [r.error, /Whether it took all of it is not said/.test(r.text), /[0-9]|does not hold|It holds/.test(r.text)]);
    // A value the fill set, which the page then writes into an ordinary field, past where an answer is cut.
    gb.remember('quiet-harbour-71');
    r = await type('Mirror', 'x');
    is('a filled value the page copies into the field being typed into: no part of it is in the answer', [true, false], [r.error, /quie|\.\.\./.test(r.text)]);
    gb.forget();

    // ── 2. radios and checkboxes ────────────────────────────────────────────────────────────────
    await go('/choices');
    for (const [name, role] of [['Plain radio', 'radio'], ['Plain box', 'checkbox']]) {
      r = await click(name, role);
      is(`${name}, as the browser draws it: pressed itself, and its state said`, [false, `Clicked ${role} "${name}". It is now checked. Something on the page changed.`], [r.error, r.text]);
    }
    const drawn = {}, pressed = {};
    for (const [name, role, how] of [['Cover', 'radio', 'under a span of its own label'], ['Zero', 'radio', 'with no size, in its label'], ['Clip', 'checkbox', 'clipped to a pixel, its label beside it'],
      ['Far', 'checkbox', 'off the page, its label on it'], ['Terms', 'checkbox', 'whose label is a link but for its last words']]) {
      const n = asked.length;
      r = await click(name, role);
      const a = asked.slice(n).find(x => x.action === 'click' && !x.did);
      drawn[`a ${role} ${how}`] = [false, `Clicked ${role} "${name}" by its label. It is now checked. Something on the page changed.`, name, role, 'input'];
      pressed[`a ${role} ${how}`] = [r.error, r.text, a?.target?.name, a?.target?.type, a?.target?.tag];
    }
    // One row for the five: only the drawings that came out another way are in what it prints.
    const wrong = Object.keys(drawn).filter(k => JSON.stringify(pressed[k]) !== JSON.stringify(drawn[k]));
    is('five ways a page draws a radio or a checkbox under its label: each pressed by its label, asked as what it is, and its state said',
       { of: 5, wrong: {} }, { of: Object.keys(drawn).length, wrong: Object.fromEntries(wrong.map(k => [k, pressed[k]])) });
    r = await click('Clip', 'checkbox');
    is('… and pressed again: not checked', true, /It is now not checked\./.test(r.text));
    const no = [await click('Wipe', 'checkbox'), await click('Other', 'checkbox'), await click('Veil', 'checkbox')];
    await readPage();
    is('under a label that is all a button, under another box\'s label, and with a layer over it and its label: refused, all three', [true, true, true],
       no.map(o => o.error && /something else is on top of it/.test(o.text)));
    is('… and nothing else was pressed for them: not the button, not the other box', [[], true], [site.forms.pressed(), /checkbox "Spare" \[e\d+\]/.test(page)]);
    r = await click('Stubborn', 'checkbox');
    is('one its page unchecks: said as it is after, not as pressed', true, /It is now not checked\./.test(r.text));
    r = await click('Drawn', 'checkbox');
    is('a checkbox a page makes of its own: its state from what it says of itself', 'Clicked checkbox "Drawn". It is now checked. Something on the page changed.', r.text);
    const veiled = [await click('offer 51', 'link'), await click('offer 1052', 'link')];
    is('a link in a frame with a layer over the frame, this site\'s and one of the other site inside it: refused', [true, true], veiled.map(o => o.error && /on top of/.test(o.text)));
    r = await click('offer 50', 'link');
    is('… and one in a frame of this site with nothing over it is pressed', [false, true], [r.error, /^Clicked link "offer 50"\./.test(r.text)]);
    await readPage();
    r = await click('Reload', 'checkbox');
    is('one that takes the page somewhere: where it went, and no state', [false, `Clicked checkbox "Reload". The page went to ${site.base}/other.`], [r.error, r.text]);

    // ── 3. many frames ──────────────────────────────────────────────────────────────────────────
    const guarded = async () => {
      const all = [...gb.sessions.keys()], ok = await Promise.all(all.map(s => gb.armed.get(s)));
      return [(await gb.frames()).length >= 30, all.length > 10, ok.every(x => x === true)];
    };
    r = await go('/quote?frames=30&reach=1');
    is('a form among 30 frames: open, read and pictured in seconds, every offer of every frame read', [true, true, true, 36],
       [r.ms < 15000, /button "Get my quote"/.test(page), (await call('look')).picture, (page.match(/link "offer /g) || []).length]);
    is('… with every one of its frames attached and guarded', [true, true, true], await guarded());
    // Each of the 36 asks for the fleet's port (1, here) as it loads: refused by the browser, whatever answers there.
    const tried = () => new Set(gb.refused.filter(x => /\/part-\d+$/.test(x.where)).map(x => x.where)).size;
    for (let i = 0; i < 60 && tried() < 36; i++) await sleep(50);
    is('… so what each of them asks of the fleet\'s port is refused, all 36', 36, tried());
    await type('Business name', 'Acme Bakery'); await type('Phone', '5550104477'); await type('Start date', '12/31/2026');
    r = await click('No, I rent', 'radio');
    is('… and filled: its masked fields, and a radio drawn on its label', [false, true], [r.error, /by its label\. It is now checked\./.test(r.text)]);
    r = await click('Get my quote', 'button');
    is('… and sending it is asked of the owner first, as ever: nothing is sent', [true, true, 0], [r.error, /^HELD .*submit/.test(r.text), site.forms.quotes().length]);
    yes = true; r = await click('Get my quote', 'button'); yes = false;
    is('… and with their yes it goes, with what the fields held', [false, [{ business: 'Acme Bakery', phone: '(555) 010-4477', start: '12/31/2026', own: 'no' }]],
       [r.error, site.forms.quotes().map(x => Object.fromEntries(new URLSearchParams(x)))]);
    await go('/quote?frames=30&stall=1');
    for (let i = 0; i < 60 && !gb.page().busy.size; i++) await sleep(50);
    r = await click('Yes, I own it', 'radio');
    is('a frame of it that never answers: still loading, and a press does not wait for it', [true, false, true, true],
       [gb.page().busy.size > 0, r.error, /It is now checked/.test(r.text), r.ms < 10000]);
    await go('/quote?frames=30&churn=1');
    await sleep(600);
    r = await click('Yes, I own it', 'radio');
    is('frames that come and go without a pause: a press ends once its writes are no longer watched for', [false, true, true], [r.error, /It is now checked/.test(r.text), r.ms < 20000]);
    r = await call('look');
    is('… and a picture is taken or refused in words, never one with a frame it could not cover', true, r.picture !== r.error && (r.picture || /could not be covered/.test(r.text)));

    // ── 6. turned away ──────────────────────────────────────────────────────────────────────────
    let opened = '';
    const said = async (p) => { const o = await go(p); opened = o.text; return [o.text, page].map(x => (/turned the browser away/.test(x) ? 'away' : /proof of a person/.test(x) ? 'person' : '') + (/ask --browser/.test(x) ? ' ask' : '')); };
    is('a 403, "Access Denied" with a 200, and a 429: open and tree both say stop, and ask the owner', [['away ask', 'away ask'], ['away ask', 'away ask'], ['away ask', 'away ask']],
       [await said('/denied'), await said('/denied?soft=1'), await said('/busy-site')]);
    is('a captcha: the owner\'s to answer', ['person ask', 'person ask'], await said('/human'));
    is('an ordinary page that talks about both, and the form with its frames: nothing is said', [['', ''], ['', '']], [await said('/denied-story'), await said('/quote?frames=2')]);
    // With no body the browser calls a refusal an error and draws a page of its own.
    is('a 403 and a 429 with an empty page: open and tree say the same as with one, and no technical error', [['away ask', 'away ask', false], ['away ask', 'away ask', false]],
       [[...await said('/nobody?code=403'), /net::/.test(opened)], [...await said('/nobody?code=429'), /net::/.test(opened)]]);
    const inSpaceNow = async (fn) => { const was = process.env.GHOSTFLEET_SPACE; process.env.GHOSTFLEET_SPACE = '1'; try { return await fn(); } finally { if (was === undefined) delete process.env.GHOSTFLEET_SPACE; else process.env.GHOSTFLEET_SPACE = was; } };
    const sent = (x) => [/turned the browser away/.test(x), /ask --browser/.test(x), /does not let this server in, and that it needs a ghost on their own computer/.test(x)];
    for (const [what, paths] of [['a page', ['/denied', '/denied?soft=1', '/busy-site']], ['an empty page', ['/nobody?code=403', '/nobody?code=429']]]) {
      const got = [];
      await inSpaceNow(async () => { for (const p of paths) { const o = await go(p); got.push(sent(o.text), sent(page)); } });
      is(`in a space, a refusal with ${what}: open and tree do not hand the browser over, and name a ghost on the owner's own computer`, got.map(() => [true, false, true]), got);
    }
    is('… and a captcha there is still the owner\'s to answer, in this browser', ['person ask', 'person ask'], await inSpaceNow(() => said('/human')));
    is('… also one that comes with a 403', ['person ask', 'person ask'], await inSpaceNow(() => said('/human?code=403')));
    // What is read is this answer's status: these leave the refused page in the tab.
    const after = [];
    for (const p of ['/nobody?code=204', '/download?name=a.bin']) for (const before of ['/denied', '/nobody?code=403']) { await go(before); const o = await call('open', { url: `${site.base}${p}` }); after.push([o.error, /turned the browser away/.test(o.text), /could not be opened: net::/.test(o.text)]); }
    is('an address that never becomes a page (a 204, a download), after one that was refused: not that refusal again', after.map(() => [true, false, true]), after);
    const shut = await portal({ username: 'u', password: 'p', code: '123456' });
    await shut.close();
    const none = [];
    for (const url of [`${shut.base}/`, 'http://no-such-name.invalid/']) { await go('/nobody?code=403'); const o = await call('open', { url }); none.push([o.error, /turned the browser away/.test(o.text), /could not be opened: net::ERR_/.test(o.text)]); }
    is('a connection refused and a name that is not found, after one that was refused: the technical error', [[true, false, true], [true, false, true]], none);
    const own = [];
    for (const url of ['http://127.0.0.1:1/', `${site.base}/nobody?code=302&to=${encodeURIComponent('http://127.0.0.1:1/')}`]) { await go('/nobody?code=403'); const o = await call('open', { url }); own.push([o.error, /turned the browser away|net::/.test(o.text), /this computer/.test(o.text)]); }
    is('this computer\'s own address, and a redirect to it, after one that was refused: in their own words', [[true, false, true], [true, false, true]], own);
    const agent = (await gb.b.cdp.send('Browser.getVersion')).userAgent;
    is('and the browser says what it is: its own user agent, headless in it, and no argument that hides it', [[agent], true, []],
       [[...new Set(site.forms.agents())], /Headless/.test(agent), GB.browserArgs({ profile: '/p' }).filter(a => /user-agent|AutomationControlled/i.test(a))]);

    // ── 4. a sign-in the ghost has none for ─────────────────────────────────────────────────────
    r = await call('signins');
    is('with no sign-in kept: signins says to ask the owner to sign in here, and to go on after', [true, true], [/ask --browser "Sign in to/.test(r.text), /go on from there with tree/.test(r.text)]);
    // What the owner does in it: a person's clicks and keys, sent to the page itself.
    const owner = async (field, text, press, to) => {
      const pg = gb.page(), ev = async (e) => (await gb.callOn(pg.sessionId, 'Runtime.evaluate', { expression: e, returnByValue: true })).result.value;
      const at = async (sel) => { const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await gb.callOn(pg.sessionId, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
      for (const [i, f] of field.entries()) { await at(f); await gb.callOn(pg.sessionId, 'Input.insertText', { text: text[i] }); }
      await at(press);
      for (let i = 0; i < 100 && !(gb.page()?.url || '').endsWith(to); i++) await sleep(50);
      await sleep(300);
    };
    const signIn = async () => { await owner(['[name=username]', '[name=password]'], ['u', 'p'], 'button', '/login/code'); await owner(['[name=otp]'], ['123456'], 'button:not([type=button])', '/inside'); };
    for (const [how, words] of [['view', 'the live view'], ['window', 'a window']]) {
      await go('/login');
      const shown = await gb.show(how), during = await call('tree');
      await signIn();
      const opens = asked.filter(a => a.action === 'open').length, back = await gb.hide();
      await readPage();
      is(`the owner signs in, in ${words}, and gives it back: the ghost waited, and is signed in on the page they left, with nothing opened again`,
         [true, true, true, true, true, 0], [shown.ok, during.error && /the owner has the browser/.test(during.text), back.ok, page.includes(`at ${site.base}/inside`), /Signed in as the ghost/.test(page),
                                             asked.filter(a => a.action === 'open').length - opens]);
      r = await click('Reports', 'link');
      is('… and goes on from there', [false, true], [r.error, /The page went to/.test(r.text)]);
      await gb.b.cdp.send('Storage.clearCookies', {});
      await go('/inside');
      is('… (that was the owner\'s sign-in: with its cookies gone, it is signed out)', false, /Signed in as the ghost/.test(page));
    }
    await go('/login');
    await gb.show('window'); await signIn();
    await gb.b.cdp.send('Target.closeTarget', { targetId: gb.current });
    await sleep(500);
    await gb.hide(); await go('/inside');
    is('the owner closes the last tab, then gives it back: signed in all the same', true, /Signed in as the ghost/.test(page));
    // On Linux the browser ends with its last tab, and nothing can be asked of it after. On a Mac it
    // stays up, so here it is ended with it, to have that road walked on both.
    const closes = async (gone) => {
      const b = gb.b;
      await b.cdp.send('Target.closeTarget', { targetId: gb.current }).catch(() => {});
      b.cdp.send('Browser.close').catch(() => {});
      for (let i = 0; gone && i < 100 && gb.b; i++) await sleep(50);
      return !gb.b;
    };
    // Nothing held from the row before either, or a row that lost its own copy passes on that one.
    const signedOut = async () => { gb.left = null; await gb.b.cdp.send('Storage.clearCookies', {}); await go('/login'); };
    for (const [gone, words] of [[true, 'and it is gone before they press Hide'], [false, 'and they press Hide while it is ending']]) {
      await signedOut();
      await gb.show('window'); await signIn();
      const opens = asked.filter(a => a.action === 'open').length, ended = await closes(gone), back = await gb.hide();
      await readPage();
      is(`the browser ends with its last tab, ${words}: signed in, on the page they left, with nothing opened again`,
         [gone, true, true, true, 0], [ended, back.ok, page.includes(`at ${site.base}/inside`), /Signed in as the ghost/.test(page), asked.filter(a => a.action === 'open').length - opens]);
    }
    // A browser that is ending can go at any moment of a Hide, and on Linux it went at the one the rows
    // above do not reach here: while it was being asked for its cookies. So these choose the moment,
    // from inside the call that asks (the first one Hide makes, not one the engine makes as they go).
    const asHideAsks = (answer) => {
      const b = gb.b, keep = gb.keep, send = b.cdp.send, was = { asked: false };
      gb.keep = function () {
        gb.keep = keep;
        b.cdp.send = (m, ...a) => { if (m !== 'Storage.getCookies') return send(m, ...a); b.cdp.send = send; was.asked = true; return answer(b, send); };
        const k = keep.call(gb);
        b.cdp.send = send;
        return k;
      };
      return was;
    };
    const goes = async (b, send) => { send('Browser.close').catch(() => {}); while (gb.b === b) await sleep(20); throw new Error('Storage.getCookies: the browser is gone'); };
    const closeTab = async () => { await gb.b.cdp.send('Target.closeTarget', { targetId: gb.current }).catch(() => {}); for (let i = 0; i < 100 && gb.order.length; i++) await sleep(20); };
    for (const [words, answer, tab] of [
      ['the browser goes while Hide asks it for its cookies, its tab still open', goes, true],
      ['its tab goes while Hide asks, and it answers that it has no cookies', async () => { await closeTab(); return { cookies: [] }; }, true],
      ['with no tab left, a browser that would say it has no cookies', async () => ({ cookies: [] }), false],
    ]) {
      await signedOut();
      await gb.show('window'); await signIn();
      const opens = asked.filter(a => a.action === 'open').length;
      if (!tab) await closeTab();
      const hide = gb.b ? asHideAsks(answer) : { asked: false };
      const back = await gb.hide(), held = gb.left;
      await readPage();
      is(`${words}: signed in, on the page they left, with nothing opened again and nothing kept back for later${tab ? '' : '; and it was not asked'}`,
         [tab, true, true, true, 0, null], [hide.asked, back.ok, page.includes(`at ${site.base}/inside`), /Signed in as the ghost/.test(page), asked.filter(a => a.action === 'open').length - opens, held && 'held']);
    }
    const startPiped = gb.startPiped;
    for (const [words, fails] of [
      ['cannot be made', async () => { throw new Error('no room for it'); }],
      ['goes as it starts', async (...a) => { await startPiped.call(gb, ...a); const b = gb.b, send = b.cdp.send; b.cdp.send = (m, ...x) => (m === 'Target.getTargets' ? goes(b, send) : send(m, ...x)); }],
    ]) {
      await signedOut();
      await gb.show('window'); await signIn();
      gb.remember('a-word-it-filled');
      gb.startPiped = (...a) => { gb.startPiped = startPiped; return fails(...a); };
      const failed = await gb.hide(), masked = gb.values.has('a-word-it-filled');
      await readPage();
      is(`the browser that Hide launches ${words}: it says so, and the ghost's next call starts one signed in, on the page they left, with what is never said still known`,
         [[false, 'launch-failed'], true, true, true], [[failed.ok, failed.why], page.includes(`at ${site.base}/inside`), /Signed in as the ghost/.test(page), masked]);
    }
    await signedOut();
    await gb.show('window');
    await gb.callOn(gb.page().sessionId, 'Runtime.evaluate', { expression: 'document.cookie = "quietly=yes; path=/"' });
    await sleep(2500);
    const quiet = await closes(true);
    await call('tree');
    is('… and so is one that signed them in without loading a page', [true, true],
       [quiet, (await gb.b.cdp.send('Storage.getCookies', {})).cookies.some(c => c.name === 'quietly' && c.value === 'yes')]);
    await signedOut();
    await gb.show('window'); await signIn();
    const over = await closes(true);
    await gb.call('done'); await go('/inside');
    is('… but not past the ghost\'s own done: what was held of it is dropped', [true, false], [over, /Signed in as the ghost/.test(page)]);

    // ── a page whose process is ended, as a space's memory guard ends the biggest one ─────────────
    // Its tab stays with nothing in it. Every tool but the two about tabs says that it is gone, with the reason
    // where the guard left one, and opening it again is all it takes.
    const endPages = async () => {
      const { processInfo } = await gb.b.cdp.send('SystemInfo.getProcessInfo');
      for (const p of processInfo) if (p.type === 'renderer') try { process.kill(p.id, 'SIGKILL'); } catch {}
      for (let i = 0; i < 100 && !gb.page()?.ended; i++) await sleep(20);
    };
    await go('/fields'); await endPages();
    const gone = [await call('tree'), await call('look'), await type('Name', 'Acme')], tabs = await call('tabs');
    is('a page whose process ended: tree, look and type each say it is gone, and not that it is empty', [[true, true, false], [true, true, false], [true, true, false]],
       gone.map(o => [o.error, /not empty, it is gone: the program that showed it ended/.test(o.text), /nothing to read|ran out of memory/.test(o.text)]));
    is('… its tab is still listed, and opening it again brings it back', [false, true, false], [tabs.error, tabs.text.includes('/fields'), (await go('/fields')).error || !/"Name"/.test(page)]);
    fs.mkdirSync(path.dirname(memoryMark()), { recursive: true }); fs.writeFileSync(memoryMark(), '');
    await inSpaceNow(endPages);
    is('… and with the guard\'s own word it says why: the space ran out of memory', [true, true], await call('tree').then(o => [o.error, /this space ran out of memory and closed it/.test(o.text)]));
    await go('/fields'); fs.utimesSync(memoryMark(), new Date(Date.now() - 60e3), new Date(Date.now() - 60e3)); await inSpaceNow(endPages);
    is('… but not for one of a minute ago, which was about something else', [true, false], await call('tree').then(o => [o.error, /ran out of memory/.test(o.text)]));
    await go('/fields'); fs.writeFileSync(memoryMark(), '');
    await inSpaceNow(async () => { process.kill(gb.b.pid, 'SIGKILL'); for (let i = 0; i < 100 && gb.b; i++) await sleep(20); });
    is('… and a whole browser that went for that reason says so with the next answer', true, /had closed because this space ran out of memory; it was started again/.test((await call('open', { url: `${site.base}/fields` })).text));
  } catch (e) {
    is('the rows ran to their end', '', String(e && e.stack || e).slice(0, 400));
  } finally {
    await gb.call('done');
    await site.close();
  }
}

process.stdout.write(`${rows.join('\n')}\n`);
try { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exit(0);
