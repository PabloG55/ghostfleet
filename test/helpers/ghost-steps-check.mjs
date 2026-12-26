// test/helpers/ghost-steps-check.mjs — a window is let settle after a press, and several steps go in one call
// (lib/ghost-screen.mjs settled and steps), against a made-up desk that moves (test/helpers/screen-desk.mjs).
//
// The clock is the check's own, so a wait of four seconds takes none and is measured exactly. What answers
// for the server decides with the real guard (screenDecide) and lets an Allow once through once, as
// lib/ghosts.mjs holdOrOnce does. What a batch asks of it is compared, word for word, with what the same
// steps ask as calls of their own: that is the same checks and the same rows in the audit, no more and no
// less. Every rule that stops a batch is asked in the middle of one and as its last step, and beside each
// is a batch that goes through, since one that never presses anything would pass the first half alone.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as G from '../../lib/ghost-guard.mjs';
import * as M from '../../lib/ghosts-model.mjs';
import { Screen, MOVING, PAUSED, STOPPED, STAYED, SETTLE_MS, STILL_MS, STEPS_MAX, QUIET_MS, stepsWrong } from '../../lib/ghost-screen.mjs';
import { dropPause, markOwner } from '../../lib/ghost-watch.mjs';
import { Desk, el, field } from './screen-desk.mjs';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'steps-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const words = (r) => (r.content || []).map(c => c.text || '').join(' ');
const H = 4242;

// A desk, a ghost at it, and the server between: `ask(q, n)` answers the nth request in the server's place
// when it returns something. `on(op, a, desk)` runs after each request, as the world going on.
function at(app, { ask = () => null, on = () => {}, guard = {}, wins = null, dir = null, pictures = false } = {}) {
  let t = 1000;
  const S = { asked: [], once: new Set(), lastHold: null, guard, get t() { return t; }, wait: (ms) => { t += ms; } };
  const desk = S.desk = new Desk({ app, wins, now: () => t, sleep: async (ms) => { t += ms; }, log: (j) => on(j.op, j, desk) });
  const check = async (q) => {
    S.asked.push(structuredClone(q));
    const own = await ask(q, S.asked.length);
    if (own) return own;
    if (q.did) return { verdict: 'allow' };
    if (q.vault !== undefined) return { verdict: 'deny', reason: 'A ghost never looks inside a password manager.' };
    const d = G.screenDecide(q, S.guard);
    if (d.verdict === 'allow') return { verdict: 'allow', text: 'ok', ...(d.act.action === 'hands' ? { by: 'always' } : {}) };
    if (S.once.delete(d.fp)) return { verdict: 'allow', text: 'allowed once', ...(d.act.action === 'hands' ? { by: 'once' } : {}) };
    S.lastHold = d.fp;
    return { verdict: 'hold', reason: `HELD: ${d.acts[0].reasons.join(',')}. Ask the owner.` };
  };
  S.s = new Screen({ helper: desk, check, dir, shots: pictures ? path.join(tmp, 'shots') : null, now: () => t, sleep: async (ms) => { t += ms; }, timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  S.call = (tool, a = {}) => S.s.call(tool, { handle: H, ...a });
  S.steps = (steps, a = {}) => S.s.call('steps', { handle: H, steps, ...a });
  // What reached the window, and what the server was asked before a press.
  S.pressed = () => desk.sent.filter(x => /^bg:/.test(x) || x === 'click' || x === 'type');
  S.about = () => S.asked.filter(q => !q.did).map(q => q.vault !== undefined ? `vault ${q.vault}` : `${q.action} ${q.target?.name || q.press?.target?.name || ''}`.trim());
  S.state = () => desk.wins[0]?.state;
  return S;
}
const click = (name, o = {}) => ({ do: 'click', name, ...o }), type = (name, text, o = {}) => ({ do: 'type', name, text, ...o }), TREE = { do: 'tree' };

// Buttons that each note that they were pressed, and fields; `more` puts anything else in the window.
const PAD = (names, o = {}) => ({ title: 'Invoices', process: 'acme-billing', start: { pressed: [], ...(o.start || {}) },
  view: (s, t) => [...['Client', 'Amount'].map(n => field(n, n, s[n] || '', o.field)), field('Key', 'Key', '•'.repeat((s.Key || '').length), { password: true }), ...names.map(n => el(n, 'Button', n, { ...(o.button || {}), ...(o.of?.[n] || {}) })), el('log', 'Text', `Pressed: ${s.pressed.join(', ')}`), ...(o.more?.(s, t) || [])],
  press: (id, s, desk, how) => { s.pressed.push(id); o.press?.(id, s, desk, how); }, typed: o.typed, keys: o.keys, adds: o.adds, picture: o.picture });

// ── the window settles ───────────────────────────────────────────────────────────────────────
{
  const A = at('form');
  for (const [n, v] of [['Client name', 'Acme Norte'], ['Tax number', '1'], ['City', 'Quito'], ['Phone', '5']]) await A.call('type', { name: n, text: v });
  await A.call('tree');
  await A.call('click', { name: 'Next' });
  const from = A.t, r = await A.call('tree');
  is('a tree right after a press waits for the page to come, through one that says "Checking…", and says nothing of waiting', [true, false, false, true],
     [/Client reference: CL-4417/.test(words(r)), /Checking/.test(words(r)), /still changing/.test(words(r)), A.t - from < SETTLE_MS]);
}
{
  // A stopwatch: no two readings are the same.
  const watch = PAD(['Start'], { more: (s, t) => [el('sw', 'Text', `${(t / 100).toFixed(1)}`)] });
  const A = at(watch);
  const from = A.t; await A.call('click', { name: 'Start' });
  const r = await A.call('tree'), took = A.t - from;
  is('a window that never settles is told at the cap, counted from the press, and the answer says it did not settle', [true, true, true],
     [took >= SETTLE_MS, took < SETTLE_MS + 700, words(r).endsWith(MOVING('call tree again in a moment').trim())]);
  const B = at(watch);
  await B.call('click', { name: 'Start' }); B.wait(2500);
  const b0 = B.t; await B.call('tree');
  const C = at(watch);
  await C.call('click', { name: 'Start' }); C.wait(SETTLE_MS);
  C.desk.sent.splice(0); const c0 = C.t, c = await C.call('tree');
  is('… however long the ghost took to ask: what is left of the time is waited, and none once it is over, when it is read once and nothing is said of it', [true, 1, true, false],
     [B.t - b0 < SETTLE_MS - 2500 + 700, C.desk.sent.filter(x => x === 'tree').length, C.t - c0 < 700, /still changing/.test(words(c))]);
  const D = at(watch); D.desk.sent.splice(0);
  await D.call('tree');
  const E = at(null, { wins: [{ app: watch }, { app: { ...watch, title: 'Notes', process: 'notes' } }] });
  await E.call('click', { name: 'Start' }); E.desk.sent.splice(0); await E.s.call('tree', { handle: H + 1 });
  is('… and with nothing pressed, or a press in another program, a window is read once', [1, 1], [D, E].map(x => x.desk.sent.filter(o => o === 'tree').length));
  const F = at(PAD(['Start'], { more: (s, t) => [el('clock', 'Text', `12:00:${String(Math.floor(t / 1000)).padStart(2, '0')}`)] }));
  const f0 = F.t; await F.call('click', { name: 'Start' }); const f = await F.call('tree');
  is('a clock that ticks once a second is not waited out: nothing moves between two ticks', [true, false], [F.t - f0 < SETTLE_MS / 2, /still changing/.test(words(f))]);
}
{
  // A spinner that turns on the screen and says nothing to a reading: the tree stands still while it works.
  const spin = (always) => PAD(['Load'], { more: (s) => (always || s.pressed.length ? [el('bar', 'ProgressBar', '')] : []) });
  const A = at(spin(false)); await A.call('tree');
  const a0 = A.t; await A.call('click', { name: 'Load' }); const a = await A.call('tree'), took = A.t - a0;
  const B = at(spin(true)); await B.call('tree');
  const b0 = B.t; await B.call('click', { name: 'Load' }); const b = await B.call('tree');
  is('a spinner that came with the press is waited for until the cap, and said; one that was always there is not', [[true, true], [true, false]],
     [[took >= SETTLE_MS, /still changing/.test(words(a))], [B.t - b0 < SETTLE_MS / 2, /still changing/.test(words(b))]]);
  A.wait(10); const c0 = A.t; await A.call('click', { name: 'Load' }); await A.call('tree');
  is('… and one that never goes away is waited for once', true, A.t - c0 < SETTLE_MS / 2);
  // The same in words, on a button or a line that stands still for a second: what it turns into is waited for.
  const said = async (what) => { const X = at(PAD(['Save'], { start: { at: 0 }, press: (id, s, d) => { s.at = d.now(); d.later(1000, () => { s.at = 0; s.note = 'Saved'; }); }, more: (s) => [el('st', 'Text', s.at ? what : s.note || 'Ready')] })); await X.call('tree'); await X.call('click', { name: 'Save' }); return /"Saved"/.test(words(await X.call('tree'))); };
  const seen = []; for (const w of ['Saving…', 'Loading the orders...', 'Guardando…', 'Please wait…', 'Espere, por favor…', 'Save as…', 'Saving is on', 'Draft']) seen.push([w, await said(w)]);
  is('… nor is a line that says it is at work taken for the end, in English or Spanish; one that only looks like it is', [['Saving…', true], ['Loading the orders...', true], ['Guardando…', true], ['Please wait…', true], ['Espere, por favor…', true], ['Save as…', false], ['Saving is on', false], ['Draft', false]], seen);
  let n = 0;
  const V = at(PAD(['Play'], { picture: () => `frame ${n++}` })); const v0 = V.t; await V.call('click', { name: 'Play' });
  const l = await V.call('look'), at4 = V.t - v0;
  const P = at(PAD(['Play'], { picture: (s) => `still ${s.pressed.length}` })); const p0 = P.t; await P.call('click', { name: 'Play' }); const p = await P.call('look');
  is('a video is seen by look, which tells it at the cap and says so; a picture that stands still is given at once', [[true, true, 'image'], [true, false]],
     [[at4 >= SETTLE_MS && at4 < SETTLE_MS + 700, /still changing/.test(words(l)), l.content[0].type], [P.t - p0 < SETTLE_MS / 2, /still changing/.test(words(p))]]);
}
{
  // WHAT A READING DID, and only it can say: a PC's look opens a minimized window behind the others. The next
  // reading finds it open, and is the one that is given.
  const BACK = /it was minimized: it is now open behind the others/, got = [];
  const min = (after) => PAD(['Minimize'], { picture: (s) => `picture ${s.turn || 0}`, press: (id, s, d) => { const go = () => { s.turn = 1; d.wins[0].minimized = true; }; if (after === 0) go(); else if (after) d.later(after, go); } });
  // Minimized by the press, by the app while the window is being waited for, and not at all.
  for (const [after, said] of [[0, true], [350, true], [null, false]]) {
    const A = at(min(after)); await A.call('click', { name: 'Minimize' }); A.desk.sent.splice(0);
    const a = await A.call('look'), n = A.desk.sent.filter(x => x === 'look').length, again = await A.call('look');
    const B = at(min(after)), b = await B.steps([click('Minimize'), { do: 'look' }]);
    got.push([after, BACK.test(words(a)) === said, n >= 2, BACK.test(words(again)), b.isError === true, BACK.test(words(b)) === said, A.desk.wins[0].minimized === true]);
  }
  is('a look that opened a minimized window says so, though the window was read again after it: alone, as the last of several steps, and when it was minimized during the wait; and one that opened none does not', [[0, true, true, false, false, true, false], [350, true, true, false, false, true, false], [null, true, true, false, false, true, false]], got);
}
// What the window turns into while it is waited for.
const VAULT = (w) => { Object.assign(w, { process: '1Password', title: 'SECRET sign-in', app: { ...w.app, view: () => [el('pw', 'Text', 'SECRET hunter2')] } }); };
{
  const watch = PAD(['Start'], { more: (s, t) => [el('sw', 'Text', `${t}`)] });
  const go = async (change, o = {}) => { let trees = 0; const A = at(watch, { on: (op, a, d) => { if (op === 'tree' && ++trees === 1) change(d); }, ...o }); await A.call('click', { name: 'Start' }); const r = await A.call('tree'); return { A, r, trees }; };
  const v = await go(d => VAULT(d.wins[0]));
  is('a window that turns into a password manager\'s while it is waited for is not read again, and the server is told which', [true, 1, false, 'vault 1Password'],
     [v.r.isError === true && /ghost never looks inside one/.test(words(v.r)), v.trees, /SECRET/.test(words(v.r) + JSON.stringify(v.A.asked)), v.A.about().at(-1)]);
  // With the person's mouse, a picture on a PC can be the screen's own: a manager's window that opens over this one.
  const over = async (own) => { let n = 0; const A = at(PAD(['Play'], { picture: () => 'still' }), { on: (op, a, d) => { if (op === 'look' && ++n === 1) d.wins.push(d.make(PAD([]), { handle: 6000, pid: 88, title: 'SECRET vault', process: '1Password' })); } }); await A.call('click', { name: 'Play' }); if (own) A.s.grant = { process: 'acme-billing', by: 'once' }; const r = await A.call('look'); return [r.isError === true, n, /ghost never looks inside one/.test(words(r)), /SECRET/.test(words(r))]; };
  is('… nor, with the person\'s mouse, is a picture taken again under one that opened over it; without it the picture is of the window alone', [[true, 1, true, false], [false, 2, false, false]], [await over(true), await over(false)]);
  const c = await go(d => { d.wins.splice(0); });
  is('… and one that closes is said to have closed', [true, true], [c.r.isError === true, /closed while it was being read/.test(words(c.r))]);
  const e = await go(d => { d.watching = true; d.mode = 'foreground'; d.esc(); });
  is('… and an Esc of the person\'s is heard in the wait', [true, 1], [words(e.r) === PAUSED, e.trees]);
}

// ── several steps in one call ────────────────────────────────────────────────────────────────
const FILL = [type('Client name', 'Acme Norte'), type('Tax number', '0991234567'), type('City', 'Quito'), type('Phone', '555 0142')];
{
  const A = at('form'), r = await A.steps([...FILL, click('Next'), TREE]), t = words(r);
  is('four fields, Next and a look at what came, in one call', [undefined, 2, 'Acme Norte', ['bg:settext', 'bg:settext', 'bg:settext', 'bg:settext', 'bg:invoke'], true, true],
     [r.isError, A.state().page, A.state().name, A.pressed(), /^All 6 steps ran\./.test(t), /Client reference: CL-4417/.test(t)]);
  is('… each with its way, in the words of a call of its own, and "look again" left out where the result is there', [true, true, false],
     [/\n1\. Typed 10 characters into "Client name" in "New client" \(handle 4242\) in the background, by message EM_REPLACESEL\.\n2\. /.test(t), /\n5\. Clicked "Next" in "New client" \(handle 4242\) in the background, by pattern Invoke\.\n6\. Tree:/.test(t), /Look again/.test(t)]);
  const B = at('orders'), b = await B.steps([click('A-1027, Acme Sur, 275.00'), click('Open'), TREE]);
  is('a button that is grey until the step before it is waited for, and pressed', [undefined, 'r26', true], [b.isError, B.state().open, /Carrier: North Rail/.test(words(b))]);
  const C = at('settings'), c = await C.steps([click('Settings'), click('Show totals'), click('Weekly'), click('Save'), TREE]);
  is('things that are not there yet when the step before them returns are waited for', [undefined, 'Settings saved: weekly report, totals on'], [c.isError, C.state().note]);
  // Text in a search box moves the list under it a moment later, and with it what is first of a name.
  const LIST = PAD([], { typed: (id, s, d) => d.later(300, () => { s.found = true; }), more: (s) => ['a', 'b', 'c'].filter(x => !s.found || x === 'b').map(x => el(`open-${x}`, 'Button', 'Open')).concat(s.found ? [el('open-z', 'Button', 'Open')] : []) });
  const I = at(LIST), i = await I.steps([type('Client', 'b'), click('Open', { index: 0 })]);
  is('a thing said by its place among several of its name is counted once the window has settled, after text too', [undefined, ['open-b']], [i.isError, I.state().pressed]);
  const D = at('form'), d = await D.s.call('steps', { window: 'new cl', steps: [type('City', 'Quito'), TREE] });
  is('the window can be said by its title, and goes by its handle from then on', [undefined, 'Quito', [H, H, H]], [d.isError, D.state().city, D.asked.map(() => H)]);
}
{
  // THE SAME CHECKS AS CALLS OF THEIR OWN, and the same rows for the audit: every request to the server, whole.
  const LISTS = {
    'fields, a password and a button': [type('Client', 'Acme Norte'), type('Key', 's3cr3t!'), type('Amount', '10', { replace: true }), click('Save')],
    'a held button after a field': [type('Client', 'Acme'), click('Send')],
    'Enter in a field': [type('Client', 'Acme'), type('Amount', '10', { keys: ['enter'] })],
    'one that needs the mouse': [type('Client', 'Acme'), click('Draw')],
    'a tree at the end': [click('Save'), TREE],
  };
  const out = [];
  for (const [n, list] of Object.entries(LISTS)) {
    const make = () => at(PAD(['Save', 'Send', 'Draw'], { of: { Draw: { ways: [] } } }));
    const A = make(), B = make();
    await A.steps(list);
    // By a ghost that stops at the first that is refused, as the call of several does.
    for (const { do: tool, ...a } of list) if ((await B.call(tool, a)).isError) break;
    if (JSON.stringify(A.asked) !== JSON.stringify(B.asked) || !A.asked.length || JSON.stringify(A.pressed()) !== JSON.stringify(B.pressed())) out.push([n, A.asked, B.asked]);
  }
  is('the server is asked for each step exactly what a call of its own asks, before the press and after it, and the same reaches the window', [], out);
  const P = at(PAD(['Save', 'Send'])), r = await P.steps([type('Key', 's3cr3t!'), type('Client', 'quiet words'), click('Send'), type('Amount', 'never typed')]);
  is('a password typed in a step is in no request and no answer, and other typed text is in its own request alone', [false, 1, false, false],
     [JSON.stringify([P.asked, r]).includes('s3cr3t'), P.asked.filter(q => !q.did && q.text === 'quiet words').length, /quiet words|never typed/.test(words(r)), JSON.stringify(P.asked).includes('never typed')]);
}
{
  // Each is asked when its turn comes, of the window as it is then.
  const seen = [];
  const A = at(PAD(['Save', 'Close'], { press: (id, s) => { if (id === 'Save') s.turned = true; }, more: () => [] }), {});
  A.desk.wins[0].app.view = ((was) => (s, t) => was(s, t).map(e => (e.name === 'Close' && s.turned ? { ...e, help: 'Send to the client' } : e)))(A.desk.wins[0].app.view);
  const log = A.desk.log; A.desk.log = (j) => { if (j.op === 'bg') seen.push(A.about().length); log(j); };
  const r = await A.steps([click('Save'), click('Close'), click('Save')]);
  is('a step is judged by what is there when its turn comes: a button that turned into one that sends is held, though it did not when the call began', [true, ['Save'], ['click Save', 'click Close']],
     [/HELD: issue/.test(words(r)), A.state().pressed, A.about()]);
  is('… and no step is asked about before the one before it was pressed', [1], seen);
  // The same as the last step, for each kind, and for one that can only be done with the person's hands by then.
  const last = [];
  for (const [help, why] of [['Send to the client', 'HELD: issue'], ['Pay now', 'HELD: pay'], ['Delete record', 'HELD: void'], ['', 'HELD: hands']]) {
    for (const list of [[click('Save'), click('Close')], [click('Close'), click('Save'), click('Close'), TREE]]) {
      const C = at(PAD(['Save', 'Close'], { press: (id, s) => { if (id === 'Save') s.turned = true; } })), was = C.desk.wins[0].app.view;
      C.desk.wins[0].app.view = (s, t) => was(s, t).map(e => (e.name === 'Close' && s.turned ? (help ? { ...e, help } : { ...e, ways: [] }) : e));
      const c = await C.steps(list);
      if (!c.isError || !words(c).includes(why) || C.state().pressed.at(-1) !== 'Save' || C.desk.sent.includes('watch:foreground')) last.push([help, list.length, words(c), C.state().pressed]);
    }
  }
  is('… as the last step too, whether it sends, pays or deletes by then, or can only be done with the person\'s mouse', [], last);
  const B = at(PAD(['Save', 'Close'])), b = await B.steps([click('Save'), click('Close'), click('Save')]);
  is('… while the same three go through when nothing turned', [undefined, ['Save', 'Close', 'Save']], [b.isError, B.state().pressed]);
}

// ── what stops it ────────────────────────────────────────────────────────────────────────────
const HELD = { 'Send invoice': 'issue', 'Pay now': 'pay', 'Delete record': 'void', '\u25a2': null };
{
  const mid = [], end = [];
  for (const [n, why] of Object.entries(HELD)) {
    if (!why) continue;
    const A = at(PAD(['Save', n])), a = await A.steps([type('Client', 'Acme'), click(n), click('Save'), TREE]);
    if (!a.isError || A.state().pressed.length || !words(a).includes(`HELD: ${why}`) || A.about().length !== 2) mid.push([n, words(a), A.state().pressed]);
    const B = at(PAD(['Save', n])), b = await B.steps([type('Client', 'Acme'), click('Save'), click(n)]);
    if (!b.isError || B.state().pressed.join() !== 'Save' || !words(b).includes(`HELD: ${why}`)) end.push([n, words(b), B.state().pressed]);
  }
  is('one that sends, pays or deletes is held in the middle of a call: it is not pressed, and nothing after it is asked about or pressed', [], mid);
  is('… and as its last step', [], end);
  const A = at(PAD(['Save', 'Send'])), a = words(await A.steps([type('Client', 'Acme'), click('Send'), type('Amount', '10'), click('Save')]));
  is('the answer says which ran, which one stopped it and why, and which never ran', [true, true, true, true],
     [/^1 of 4 steps ran:\n1\. Typed 4 characters into "Client"/.test(a), /\nStep 2 of 4 \(click "Send"\) did not go through, and stopped the rest: HELD: issue\. Ask the owner\./.test(a), /Never ran: 3 \(type into "Amount"\), 4 \(click "Save"\)\. Nothing that did not run will run by itself, after a yes either\./.test(a), /What ran is done: do not send it again\. If you go on, go on from step 2\.$/.test(a)]);

  const act = G.screenAct({ action: 'click', target: { name: 'Send', type: 'Button' }, window: { title: 'Invoices', process: 'acme-billing' } }), run = { kind: 'bash', name: 'git', args: ['push'] };
  const told = [M.heldReason({ acts: [act] }, []), M.holdNote({ acts: [act] }, 'once', []), M.holdNote({ acts: [act] }, 'always', [])], alone = /That press alone: what ran before it in the same `steps` call is done, so do not send it again\./;
  is('what the server tells the ghost, held and allowed, is of that press alone, and never that nothing ran', [true, false, true, true], [/That was not done\. /.test(told[0]), /Nothing ran/.test(told[0]), alone.test(told[1]), alone.test(told[2])]);
  is('… and of a command it is what it was', [true, false], [/Nothing ran\. /.test(M.heldReason({ acts: [run] }, [])), alone.test(M.holdNote({ acts: [run] }, 'once', []))]);

  // The owner's yes, afterwards.
  A.once.add(A.lastHold); const before = A.state().pressed.length; A.wait(5000);
  const quiet = A.state().pressed.length - before;
  await A.call('click', { name: 'Send' });
  is('a yes afterwards presses nothing by itself; the ghost\'s own press of that one goes, and the steps after it still have not run', [0, ['Send'], ''], [quiet, A.state().pressed, A.state().Amount || '']);
  const B = at(PAD(['Send', 'Save'])); await B.call('click', { name: 'Send' }); B.once.add(B.lastHold);
  const b = await B.steps([click('Send'), click('Save'), click('Send')]);
  is('a yes to one step is not one for the next: the same button twice, allowed once, is pressed once and held', [true, ['Send', 'Save']], [/Step 3 of 3 \(click "Send"\) did not go through.*HELD: issue/s.test(words(b)), B.state().pressed]);
  const C = at(PAD(['Send', 'Delete'])); await C.call('click', { name: 'Send' }); C.once.add(C.lastHold);
  const c = await C.steps([click('Send'), click('Delete')]);
  is('… nor is a yes to Send one for Delete', [true, ['Send']], [/HELD: void/.test(words(c)), C.state().pressed]);
}
{
  const got = [];
  for (const [n, answer] of [['no answer', () => { throw new Error('ECONNREFUSED'); }], ['an error', () => ({ verdict: 'error', text: 'HTTP 500' })], ['an empty one', () => ({})], ['switched off', () => ({ verdict: 'deny', reason: 'The owner has not let you use the screen. Nothing was done.' })]]) {
    // The third request is the second step's: the first step asks, then reports.
    for (const list of [[type('Client', 'Acme'), click('Save'), click('Close')], [type('Client', 'Acme'), click('Save')]]) {
      const A = at(PAD(['Save', 'Close']), { ask: (q, i) => (i >= 3 ? answer() : null) }), r = await A.steps(list);
      if (!r.isError || A.state().pressed.length || A.state().Client !== 'Acme' || A.asked.length !== 3) got.push([n, list.length, words(r), A.state().pressed, A.asked.length]);
    }
  }
  is('a server that does not answer, errs, says nothing, or says the owner turned the screen off, in the middle and at the last step: no press, and the rest is not asked', [], got);
}
{
  const A = at(PAD(['Save', 'Close'])), a0 = A.t, a = await A.steps([click('Save'), click('Missing'), click('Close')]);
  is('a thing that is not there is looked for until the window has had its time, and then stops the rest', [true, ['Save'], true], [/Step 2 of 3 \(click "Missing"\) did not go through.*nothing in that window is called that/s.test(words(a)), A.state().pressed, A.t - a0 >= SETTLE_MS && A.t - a0 < SETTLE_MS + 1500]);
  const B = at(PAD(['Save', 'Close', 'Grey'], { of: { Grey: { enabled: false } } })), b = await B.steps([click('Save'), click('Grey'), click('Close')]);
  is('… and so does one that stays grey', [true, ['Save']], [/Step 2 of 3 .*is disabled, so a click would do nothing/s.test(words(b)), B.state().pressed]);
  const C = at(PAD(['Save', 'Close', 'Same'], { more: () => [el('Same2', 'Button', 'Same')] })), c = await C.steps([click('Save'), click('Same'), click('Close')]);
  is('… and a name that two things have, with the list to choose from', [true, ['Save']], [/Step 2 of 3 .*2 things in that window are called that:\n0: Button "Same"/s.test(words(c)), C.state().pressed]);
}
{
  // SENT, AND NOT PLAIN THAT IT WORKED: nothing changed, an Enter that sent nothing, a window that came forward.
  const dead = PAD(['Save', 'Close', 'Dead']); dead.press = (id, s) => { if (id !== 'Dead') s.pressed.push(id); };
  const A = at(dead), a = await A.steps([click('Save'), click('Dead'), click('Close')]);
  const enter = PAD(['Close'], { start: { sent: 0 }, keys: (id, s) => { s.sent++; }, more: (s) => [el('n', 'Text', `${s.sent}`)], adds: (id, x) => (x.keys ? { stayed: true } : {}) });
  const B = at(enter, { guard: { screen: { unknown: false } } }), b = await B.steps([type('Client', 'hello', { keys: ['enter'] }), click('Close')]);
  const C = at(PAD(['Save', 'Close'], { adds: (id) => (id === 'Save' ? { focusMoved: true } : {}) })), c = await C.steps([click('Save'), click('Close')]);
  is('a press that nothing shows for, an Enter that left the text in its field, and one that brought a window to the front each stop the rest, and are said to have been sent', [[true, ['Save']], [true, []], [true, ['Save']]],
     [[/Step 2 of 3 \(click "Dead"\) was sent, and what came of it stopped the rest: .*nothing in the window changed that could be read.*Never ran: 3 \(click "Close"\).*Look before you go on\.$/s.test(words(a)), A.state().pressed],
      [words(b).includes(STAYED.trim()) && /Never ran: 2/.test(words(b)), B.state().pressed], [/brought one of its windows to the front/.test(words(c)) && /Never ran: 2/.test(words(c)), C.state().pressed]]);
}
{
  // Still changing.
  const watch = PAD(['Start', 'Stop'], { more: (s, t) => [el('sw', 'Text', `${t}`)] });
  const A = at(watch), a0 = A.t, a = await A.steps([click('Start'), click('Stop'), TREE]);
  is('a window that is still changing at the cap gets no further press', [true, ['Start'], true], [/Step 2 of 3 \(click "Stop"\) did not go through.*still changing 4 seconds after the step before it/s.test(words(a)), A.state().pressed, A.t - a0 < SETTLE_MS + 900]);
  const B = at(watch), b0 = B.t, b = await B.steps([type('Client', 'Acme'), type('Amount', '10'), click('Start'), TREE]);
  is('… while fields filled in one, a button after them and a look at the end go through, with one wait, and the look says it did not settle', [undefined, ['Start'], true, true], [b.isError, B.state().pressed, /still changing 4 seconds after your last press/.test(words(b)), B.t - b0 < SETTLE_MS + 1500]);
}

// ── the window changing between two steps ────────────────────────────────────────────────────
{
  const got = [];
  // It changes just after the first step's press went, and the next step is each kind there is, last and not.
  for (const last of [click('Close'), type('Amount', '10'), TREE, { do: 'look' }]) for (const list of [[type('Client', 'Acme'), last], [click('Save'), last], ...(last === TREE || last.do === 'look' ? [] : [[click('Save'), last, TREE]])]) {
    let read = 0, turned = false;
    const A = at(PAD(['Save', 'Close'], { picture: () => 'SECRET picture' }), { pictures: true, on: (op, a, d) => { if (turned && ['tree', 'look', 'resolve', 'bg', 'click', 'type', 'focused'].includes(op)) read++; if (op === 'bg' && !turned) { turned = true; VAULT(d.wins[0]); } } });
    const r = await A.steps(list), kept = fs.existsSync(path.join(tmp, 'shots')) ? fs.readdirSync(path.join(tmp, 'shots')) : [];
    if (!r.isError || !/ghost never looks inside one/.test(words(r)) || read || kept.length || /SECRET/.test(words(r) + JSON.stringify(A.asked)) || A.about().filter(x => x === 'vault 1Password').length !== 1) got.push([list.map(x => x.do), words(r), read, kept, A.about()]);
  }
  is('a window that turns into a password manager\'s between two steps: the next is refused before anything is read, pictured or pressed, whichever it is, last or not, and the server gets one row of it', [], got);
}
{
  const turn = async (change, list, o) => { let done = false; const A = at(PAD(['Save', 'Close']), { on: (op, a, d) => { if (op === 'bg' && !done) { done = true; change(d); } }, ...o }); const r = await A.steps(list); return { A, r: words(r), err: r.isError === true }; };
  const two = [[click('Save'), click('Close'), TREE], [type('Client', 'Acme'), click('Close')]];
  const other = [], closed = [], opened = [];
  for (const list of two) {
    const a = await turn(d => { d.wins[0].pid = 77; d.wins[0].process = 'notes'; }, list); if (!a.err || !/another program's window now/.test(a.r) || a.A.state().pressed.includes('Close')) other.push(a.r);
    const b = await turn(d => { d.wins.splice(0); }, list); if (!b.err || b.A.desk.sent.filter(x => /^bg/.test(x)).length !== 1) closed.push(b.r);
    const c = await turn(d => { d.wins.push(d.make(PAD(['Yes']), { handle: 5000, pid: 900, title: 'Overwrite?' })); }, list);
    if (!c.err || !/another window of that program opened.*handle 5000: "Overwrite\?"/s.test(c.r) || c.A.state().pressed.includes('Close')) opened.push(c.r);
  }
  is('a handle that is another program\'s window by then is not pressed in', [], other);
  is('… nor is a window that closed', [], closed);
  is('… and a window the program opened stops the presses after it, and is named', [], opened);
  const d = await turn(x => { x.wins.push(x.make(PAD(['Yes']), { handle: 5000, pid: 900, title: 'Overwrite?' })); }, [click('Save'), TREE]);
  is('… while a look at the end is given, and says one opened', [false, true], [d.err, /Tree: .*Another window of that program opened since the first step:\n- handle 5000: "Overwrite\?"/s.test(d.r)]);
  const e = await turn(x => { x.wins.push(x.make(PAD(['Yes']), { handle: 5000, pid: 78, title: 'Mail', process: 'mail' })); }, [click('Save'), click('Close')]);
  is('… and one of another program\'s, which the person may have opened, stops nothing', [false, ['Save', 'Close']], [e.err, e.A.state().pressed]);
}
{
  // A page the ghost has not read is not pressed in, and what the call reads for itself does not count as read.
  const app = PAD(['Next', 'Confirm']);
  const A = at(null, { wins: [{ app, url: 'https://acme.example/step-1' }], on: (op, a, d) => { if (op === 'bg') d.wins[0].url = 'https://acme.example/step-2'; } });
  await A.call('tree');
  const r = await A.steps([click('Next'), click('Confirm')]);
  is('a page that went on between two steps is not pressed in until the ghost has read it', [true, ['Next']], [/shows .*acme\.example\/step-2.* you last read .*step-1/s.test(words(r)), A.state().pressed]);
}

// ── the person: their mouse and keyboard, their typing, their Esc ────────────────────────────
const DRAWN = () => PAD(['Save', 'Draw', 'Draw 2'], { of: { Draw: { ways: [] }, 'Draw 2': { ways: [] } } });
{
  const got = [];
  for (const list of [[type('Client', 'Acme'), click('Draw'), click('Save')], [type('Client', 'Acme'), click('Draw')]]) {
    const A = at(DRAWN()), r = await A.steps(list);
    if (!r.isError || A.state().pressed.length || !/HELD: hands/.test(words(r)) || A.about().at(-1) !== 'hands Draw' || A.desk.sent.includes('watch:foreground')) got.push([words(r), A.state().pressed, A.about()]);
  }
  is('a step that cannot be done in the background asks for the person\'s mouse and keyboard and stops there, in the middle and at the end: they are not taken', [], got);
  const A = at(DRAWN()); await A.call('click', { name: 'Draw' }); A.once.add(A.lastHold);
  const a = await A.steps([click('Draw'), click('Save')]);
  is('… once allowed, that step is made with them, and the answer says who allowed it', [undefined, ['Draw', 'Save'], true], [a.isError, A.state().pressed, /Clicked "Draw" .* with the person's mouse and keyboard \(allowed once by the owner\)/.test(words(a))]);
  // As for calls of their own: the yes to the mouse is for the request, and for nothing the guard holds.
  const same = async (go) => { const X = at(PAD(['Draw', 'Send', 'Draw 2'], { of: { Draw: { ways: [] }, 'Draw 2': { ways: [] } } })); await X.call('click', { name: 'Draw' }); X.once.add(X.lastHold); X.asked.splice(0); await go(X); return [X.asked.filter(q => !q.did).map(q => `${q.action} ${q.target?.name || q.press?.target?.name}`), X.state().pressed]; };
  const inOne = await same(X => X.steps([click('Draw'), click('Draw 2'), click('Send')])), each = await same(async X => { for (const n of ['Draw', 'Draw 2', 'Send']) await X.call('click', { name: n }); });
  is('… and what that yes covers is what it covers for calls of their own, no more and no less: never a button the guard holds', [each, ['Draw', 'Draw 2'], true], [inOne, inOne[1], inOne[0].includes('click Send')]);
}
{
  const dir = path.join(tmp, 'steady-heron'); fs.mkdirSync(dir, { recursive: true });
  const got = [];
  // With the person's hands in use, an Esc as each request arrives, one run for each place it can fall.
  const plan = [click('Draw'), type('Client', 'Acme'), click('Save'), click('Draw 2'), TREE];
  // A new ghost reads the pause it was left with, so the last run's goes first.
  const ready = async (on) => { dropPause(dir); const A = at(DRAWN(), { dir, on: (...x) => on(...x) }); A.s.grant = { process: 'acme-billing', by: 'once' }; return A; };
  let total = 0; { const A = await ready(() => { total++; }); await A.steps(plan); if (A.state().pressed.join() !== 'Draw,Save,Draw 2') got.push(['with no Esc', A.state().pressed]); }
  let hit = 0;
  for (let at0 = 1; at0 <= total; at0++) {
    let i = 0, escaped = null;
    const A = await ready((op, a, d) => { if (++i === at0 && d.mode === 'foreground') { d.esc(); escaped = d.wins[0].state.pressed.length + (d.wins[0].state.Client ? 1 : 0); } });
    const r = await A.steps(plan);
    if (escaped === null) continue;
    hit++;
    const now = A.state().pressed.length + (A.state().Client ? 1 : 0), after = await A.call('click', { name: 'Save' }), still = A.state().pressed.length + (A.state().Client ? 1 : 0);
    // With all four presses made, the reading may be over before the key is heard: it is given, and nothing is pressed.
    if (now !== escaped || still !== escaped || words(after) !== PAUSED || (!r.isError && escaped < 4)) got.push([at0, escaped, now, still, words(r).slice(-300)]);
  }
  is('one Esc while the ghost has the person\'s mouse, at every moment of a call of five steps: nothing is pressed after it, and the next call is paused', [[], true], [got, hit > 15]);
  const A = await ready((op, a, d) => { if (op === 'click') d.esc(); }); await A.steps(plan); A.wait(20); 
  const n = A.desk.sent.length, p1 = words(await A.steps([click('Save')])), asked = A.desk.sent.slice(n).filter(x => x !== 'hello' && x !== 'state');
  markOwner(dir, new Date(A.t + 60000)); A.wait(120000);
  const p2 = await A.steps([click('Save')]);
  is('… a call of several steps is paused too, before it looks for its window, and goes again after the owner\'s own word', [PAUSED, [], undefined, ['Draw', 'Save']], [p1, asked, p2.isError, A.state().pressed]);
  const B = at(DRAWN(), { on: (op, a, d) => { d.esc(); } }), b = await B.steps([type('Client', 'Acme'), click('Save')]);
  is('… and in the background an Esc is theirs and stops nothing', [undefined, ['Save']], [b.isError, B.state().pressed]);
}
{
  // THE PERSON IS TYPING while the ghost has their keyboard: a field that takes no text in the background.
  const typing = (times, list) => { const A = at(PAD(['Save'], { field: { ways: [] } })); A.s.grant = { process: 'acme-billing', by: 'once' }; A.desk.typing = times; const f = A.t; return A.steps(list).then(r => ({ A, r, took: A.t - f })); };
  const a = await typing(2, [type('Client', 'Acme'), click('Save')]);
  is('while the person types the step waits for them and its text goes in, and that they were at the keys stops the rest', [true, 'Acme', [], true, true], [a.r.isError === true, a.A.state().Client, a.A.state().pressed, a.took >= 2 * QUIET_MS, /Step 1 of 2 \(type into "Client"\) was sent, .*waited for them 2 times.*Never ran: 2 \(click "Save"\)/s.test(words(a.r))]);
  const n = await typing(0, [type('Client', 'Acme'), click('Save')]), z = await typing(1, [click('Save'), type('Client', 'Acme')]);
  is('… while nobody at the keys stops nothing, and as the last step it is only said', [[undefined, 'Acme', ['Save']], [undefined, 'Acme', ['Save'], true]], [[n.r.isError, n.A.state().Client, n.A.state().pressed], [z.r.isError, z.A.state().Client, z.A.state().pressed, /^All 2 steps ran\..*waited for them once/s.test(words(z.r))]]);
  const got = [];
  for (const list of [[click('Save'), type('Client', 'Acme'), click('Save')], [click('Save'), type('Client', 'Acme')]]) { const b = await typing(1000, list); if (!b.r.isError || b.A.state().Client || b.A.state().pressed.length !== 1 || !/The person kept typing/.test(words(b.r))) got.push([words(b.r), b.A.state()]); }
  is('… and one who goes on typing stops it there, in the middle and at the last step', [], got);
}

{
  // THE PERSON MOVES THE MOUSE while the ghost has it: the press is finished, and the next one is not begun.
  const fight = async (times, list, app = DRAWN()) => { const A = at(app); A.s.grant = { process: 'acme-billing', by: 'once' }; A.desk.fought = times; return { A, r: await A.steps(list) }; };
  const got = [], field = () => PAD(['Save'], { field: { ways: [] } });
  for (const [list, app, one] of [[[click('Draw'), click('Save'), TREE], DRAWN(), 'click "Draw"'], [[click('Draw'), type('Client', 'Acme')], DRAWN(), 'click "Draw"'], [[type('Client', 'Acme'), click('Save')], field(), 'type into "Client"']]) {
    const f = await fight(1, list, app), t = words(f.r), done = f.A.state().pressed.length + (f.A.state().Client ? 1 : 0);
    if (!f.r.isError || done !== 1 || !t.includes(`Step 1 of ${list.length} (${one}) was sent`) || !/The person moved the mouse while it was pressing/.test(t) || !/Never ran: 2/.test(t)) got.push([one, list.length, t, f.A.state()]);
  }
  is('a press the person moved the mouse in is finished and stops the rest: the next click, the next field, after a click and after typing', [], got);
  const n = await fight(0, [click('Draw'), click('Save')]), z = await fight(1, [click('Draw')]);
  is('… while a mouse left alone stops nothing, and as the last step it is only said', [[undefined, ['Draw', 'Save']], [undefined, ['Draw'], true]], [[n.r.isError, n.A.state().pressed], [z.r.isError, z.A.state().pressed, /^All 1 steps ran\..*The person moved the mouse/s.test(words(z.r))]]);
}

// ── taken back ───────────────────────────────────────────────────────────────────────────────
{
  const got = []; let total = 0;
  const plan = [type('Client', 'Acme'), click('Save'), type('Amount', '10'), click('Close'), TREE];
  { const A = at(PAD(['Save', 'Close']), { on: () => { total++; } }); await A.steps(plan); }
  const count = (s) => s.pressed.length + (s.Client ? 1 : 0) + (s.Amount ? 1 : 0);
  for (let k = 1; k < total; k++) {
    let i = 0, was = null, during = ''; const sent = [];
    const A = at(PAD(['Save', 'Close']), { on: (op, a, d) => { if (was !== null) sent.push(op); if (++i === k) { A.s.cancel(); was = count(d.wins[0].state); during = op; } } });
    const r = await A.steps(plan), more = count(A.state()) - was;
    // One press may have been on its way: never a second, and never one more after the call says stopped.
    // Taken back while its thing was being looked for, it is not on its way yet.
    if (more > (during === 'resolve' ? 0 : 1) || sent.filter(x => x === 'bg').length > 1 || (!r.isError && k < total - 4)) got.push([k, more, sent, words(r).slice(0, 200)]);
  }
  is('a call taken back at any moment makes at most the press that was on its way', [[], true], [got, total > 20]);
  const A = at(PAD(['Save'])); await A.steps([click('Save'), TREE]); A.s.cancel();
  is('… and leaves the next call alone', [undefined, ['Save', 'Save']], [(await A.steps([click('Save'), TREE])).isError, A.state().pressed]);
}

// ── its shape ────────────────────────────────────────────────────────────────────────────────
{
  const many = (n) => Array.from({ length: n }, () => click('Save'));
  const bad = [[], many(STEPS_MAX + 1), [click('Save'), TREE, click('Save')], [{ do: 'open', name: 'x' }], [{ do: 'done' }], [{ do: 'watch' }], [{ do: 'steps', steps: [] }], [click('Save'), null], [{ do: 'click', x: 1, y: 2 }], [click('Save', { x: 1, y: 2 })],
    [{ do: 'click' }], [{ do: 'type', text: 'x' }], [{ do: 'type', name: 'Client' }], [click('Save', { window: 'Other' })], [click('Save', { handle: 7 })], [click('Save', { nothingHappened: true })]];
  const got = [];
  for (const list of bad) { const A = at(PAD(['Save'])), r = await A.steps(list); if (!r.isError || !/Nothing was done\.$/.test(words(r)) || A.asked.length || A.desk.sent.length) got.push([list, words(r)]); }
  is(`more than ${STEPS_MAX} steps, none, a reading before the end, a point, no name, another window, another tool, or an argument a step does not take: refused with nothing asked and nothing done`, [], got);
  is('… and a point and a window of its own are refused in words that say what to do instead', [true, true],
     [/^step 2 is a point of a picture.*name the thing as tree shows it/.test(stepsWrong([click('Save'), { do: 'click', x: 1, y: 2 }])), /^step 1 names a window of its own: all the steps are in the one window beside them/.test(stepsWrong([click('Save', { handle: 7 })]))]);
  const A = at(PAD(['Save'])), a = await A.steps(many(STEPS_MAX));
  is(`… and ${STEPS_MAX} go through`, [8, undefined, STEPS_MAX, ''], [STEPS_MAX, a.isError, A.state().pressed.length, stepsWrong(many(STEPS_MAX))]);
  is('a string in place of the list is refused, not taken apart', true, (await at(PAD(['Save'])).s.call('steps', { handle: H, steps: 'click Save' })).isError);
}
{
  const md = M.claudeMd({ name: 'Steady Heron', screen: true }).replace(/\s+/g, ' ');
  is('a ghost that uses the screen is told of it, and that what did not run never runs by itself; one without it is not', [true, true, false],
     [/send them in one `steps` call and end it with `tree`/.test(md), /the others never run by themselves/.test(md), /`steps`/.test(M.claudeMd({ name: 'Steady Heron', screen: false }))]);
}

// ── the tool itself, on the real clock ───────────────────────────────────────────────────────
{
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const GD = path.join(tmp, 'quiet-tern'); fs.mkdirSync(GD); fs.writeFileSync(path.join(GD, '.ghost.json'), '{"name":"Quiet Tern","created":1}');
  const asked = [];
  const server = http.createServer((req, res) => { const p = []; req.on('data', d => p.push(d)); req.on('end', () => { asked.push(JSON.parse(Buffer.concat(p))); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"verdict":"allow","text":"ok"}'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(tmp, 'serve.json'), JSON.stringify({ port: server.address().port }));
  const start = (n) => {
    const log = path.join(tmp, `desk-${n}.jsonl`), seen = [];
    const p = spawn(process.execPath, [path.join(root, 'mcp/ghost-screen.mjs'), '--dir', GD, '--serve', path.join(tmp, 'serve.json')], { env: { ...process.env, GHOSTFLEET_SCREEN_HELPER: path.join(root, 'test/helpers/screen-desk.mjs'), DESK_APP: 'form', DESK_LOG: log }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = ''; const waiting = new Map();
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); seen.push(m.id); waiting.get(m.id)?.(m.result); } });
    const put = (m) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const desk = () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    return { p, seen, desk, put, call: (id, name, args) => { put({ id, method: 'tools/call', params: { name, arguments: args } }); return new Promise(r => waiting.set(id, r)); },
      list: (id) => { put({ id, method: 'tools/list' }); return new Promise(r => waiting.set(id, r)); }, bgs: () => desk().filter(j => j.op === 'bg').length, left: () => desk().findLast(j => j.left)?.left[0], exited: new Promise(r => p.on('exit', r)),
      // The desk is the tool's child, not this check's, and it writes what it was left with as it goes: that can be
      // after the tool has exited. Until its process is gone it can still write into the folder removed below.
      deskGone: () => until(() => { const pid = desk()[0]?.pid; if (!pid) return false; try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } }) };
  };
  const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise(r => setTimeout(r, 10)); };
  const w = { window: 'New client' };
  // Two at once, each its own desk: neither waits for the other.
  await Promise.all([(async () => {
    const m = start('stop'), offered = (await m.list(1)).tools.find(x => x.name === 'steps');
    m.call(2, 'steps', { ...w, steps: [...FILL, click('Next'), TREE] });
    m.call(3, 'click', { ...w, name: 'Next' });
    await until(() => m.bgs() >= 1);
    m.put({ method: 'notifications/cancelled', params: { requestId: 3 } }); m.put({ method: 'notifications/cancelled', params: { requestId: 2 } });
    const n = m.bgs(), r = await m.call(4, 'tree', w);
    is('Stop in the ghost\'s chat takes its calls back: the steps end at the press that was on its way, a call waiting behind them is never made, and the next one is', [STEPS_MAX, true, false, true, true],
       [offered?.inputSchema.properties.steps.maxItems, m.bgs() - n <= 1, m.seen.includes(3), /step 1 of 2/.test(words(r)), m.desk().filter(j => j.op === 'bg').every(j => j.route !== 'invoke')]);
    m.p.stdin.end(); await m.exited; await m.deskGone();
  })(), (async () => {
    const m = start('end');
    m.call(2, 'steps', { ...w, steps: [...FILL, click('Next'), TREE] });
    await until(() => m.bgs() >= 1);
    const n = m.bgs(); m.p.stdin.end(); const code = await m.exited;
    await m.deskGone();
    is('… and so does the end of its session: no step after it, and the screen given back', [0, true, 1, true], [code, m.bgs() - n <= 1, m.left()?.page, m.desk().some(j => j.op === 'release')]);
  })()]);
  server.close();
}

// The rows first, and a removal that fails says nothing: they are what was measured, and test/run.sh removes
// the folder these are in after it has read them. Thrown before the rows, one leftover file lost every one.
console.log(rows.join('\n'));
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);
