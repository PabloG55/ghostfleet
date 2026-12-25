#!/usr/bin/env node
// test/helpers/lead-told-check.mjs — A WORKER'S PERMISSION DIALOG GOES TO ITS LEAD FIRST, as one
// table asked of both halves at once.
//
//     node test/helpers/lead-told-check.mjs [root]     one "name <US> want <US> got" row each
//
// Whether a lead is woken is hooks/fleet-event.sh's rule, and what a phone is sent is
// bin/fleet-serve.mjs's. So no row here states the rule: each sets the markers up, fires the REAL
// hook at a real pane showing a captured dialog, lets its real wake run against a stand-in
// fleet-send, and then asks the daemon's own functions what a device with workers OFF gets from the
// record that left: the push at once, after the grace, or not at all. A hook that wrote one thing
// and a daemon that read another would be red here and green in two separate tables.
//   Both directions: a filter that dropped every dialog passes every "not" row, and one that dropped
// none passes every "at once" row. The live half (a real daemon, a decrypting push service) is in
// the permission dialogs' group of test/run.sh.
//   ITS OWN TMUX_TMPDIR, always: run by hand, the sockets below must not be the live fleet's.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { killTmux, rmDir } from './reap.mjs';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lt.')));
// Its tmux servers are killed before the folder their sockets are in goes (reap.mjs rmDir), on every
// way out: the end, a throw, and a signal, which reaches `exit` only through a handler of its own.
//   FIRST among the exit handlers. Run by hand, the wall around the machine's claude is a stand-in
// for the PATH folder that holds it, often tmux's folder too, and the wall's own handler removes it:
// after that one there is no tmux to kill a server with, and the folder went with three still up.
process.prependListener('exit', () => rmDir(T));
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(1));
process.env.TMUX_TMPDIR = path.join(T, 't');
delete process.env.TMUX; delete process.env.TMUX_PANE;
fs.mkdirSync(process.env.TMUX_TMPDIR);
const S = await import(pathToFileURL(path.join(ROOT, 'bin', 'fleet-serve.mjs')).href);
const PA = await import(pathToFileURL(path.join(ROOT, 'lib', 'permission-asks.mjs')).href);

// ── the fleets: one with everybody up, one whose master is typing, one with no master ──
const FX = path.join(ROOT, 'test', 'fixtures');
const rule = '─'.repeat(40);
const box = (f, text) => { const p = path.join(T, f); fs.writeFileSync(p, `${rule}\n❯ ${text}\n${rule}\n`); return p; };
const EMPTY = box('empty.txt', ''), TYPED = box('typed.txt', 'half a sentence');
const DLG = path.join(FX, 'claude-permission-dashed.txt'), DLG2 = path.join(FX, 'claude-permission-bash.txt');
const tmux = (sock, ...a) => execFileSync('tmux', ['-u', '-L', sock, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const show = (f) => `clear; cat '${f}'; sleep 300`;
const SOCKS = { up: 'cf-acme-api', typing: 'cf-acme-web', alone: 'cf-scratch' };
const session = (sock, name, f) => tmux(sock, 'new-session', '-d', '-s', name, '-x', '100', '-y', '40', show(f));
for (const n of ['master', 'api-lead']) session(SOCKS.up, n, EMPTY);
for (const n of ['api-2', 'api-7', 'api-9']) session(SOCKS.up, n, DLG);
session(SOCKS.typing, 'master', TYPED);
session(SOCKS.typing, 'web-2', DLG); session(SOCKS.typing, 'web-3', DLG2);
session(SOCKS.alone, 'sc-2', DLG);
const capture = async (sock, slot) => tmux(sock, 'capture-pane', '-p', '-e', '-t', slot);

// fleet-send, standing in: ok, fail, queued (mid-turn, not in the lead's turn yet) or slow.
const BIN = path.join(T, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'fleet-send'), `#!/bin/sh
case "$(cat "$HOME/send" 2>/dev/null)" in
  fail)   echo "fleet-send: no answer from the pane" >&2; exit 1 ;;
  queued) echo "fleet-send: -> master (queued #1 — it is mid-turn)"; exit 0 ;;
  slow)   sleep 2; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });

// ── one row's world: a fleet dir and a HOME of its own, so rows can run side by side ──
let n = 0;
function world({ sock = SOCKS.up, slot = 'api-2', markers = [], global = false, env = {}, send = 'ok' } = {}) {
  const dir = path.join(T, `f${++n}`), home = path.join(T, `h${n}`);
  fs.mkdirSync(dir); fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(dir, `${SOCKS.up}.api-7.parent`), 'api-lead\n');
  fs.writeFileSync(path.join(dir, `${SOCKS.up}.api-9.parent`), 'api-gone\n');      // its sub-lead has stopped
  for (const m of markers) fs.writeFileSync(path.join(dir, `${sock}.${m}`), '');
  if (global) fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'notify-lead'), '');
  fs.writeFileSync(path.join(home, 'send'), send);
  return { dir, home, sock, slot, env };
}
const fire = (w, event, slot = w.slot) => new Promise((resolve) => {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE_')));
  const p = spawn(path.join(ROOT, 'hooks', 'fleet-event.sh'), [], { stdio: ['pipe', 'ignore', 'ignore'], cwd: T,
    env: { ...base, HOME: w.home, PATH: `${BIN}:${process.env.PATH}`, CLAUDE_FLEET_DIR: w.dir, CLAUDE_FLEET_SOCK: w.sock, CLAUDE_FLEET_SLOT: slot,
           CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_KNOW: 'off', CLAUDE_FLEET_WAKE_RETRY: '1', CLAUDE_FLEET_NOTIFY_RETRY_EVERY: '1',
           CLAUDE_FLEET_NOTIFY_RETRY_TRIES: '2', CLAUDE_FLEET_NOTIFY_BLOCKED_EVERY: '1', ...w.env } });
  p.on('close', resolve);
  p.stdin.end(JSON.stringify({ hook_event_name: event, session_id: `s-${slot}`, cwd: T, transcript_path: '', prompt: 'go',
    tool_name: 'Bash', message: event === 'Notification' ? 'Claude needs your permission' : '', notification_type: 'permission_prompt' }));
});

// ── what a device gets: the daemon's own steps, at the first scan and again when the grace is over ──
const worker = S.fleetWorker({ ghostSock: 'cf-ghosts', parents: () => new Set() });
const wake = PA.leadWake || (() => '');
const untold = PA.untoldEvents || (() => []);
async function askOn(w, slot = w.slot) {
  const [a] = await PA.collectAsks([{ sock: w.sock, slot, status: 'need-you', ts: 1 }], { projectOf: new Map([[w.sock, 'acme-api']]), capture, now: 1000 });
  return a;
}
function sent(ask, dirs, workers) {
  const seen = new Map(), wait = new Map();
  PA.askEvents([], seen);                                   // the baseline
  const news = PA.askEvents([ask], seen), opts = { worker, wake: a => wake(dirs, a), grace: 30 };
  const at = (events, now) => S.deviceSends([{ endpoint: 'e', workers }], events, { now, debounce: 0, last: new Map(), worker }).due.flatMap(x => x.events).length;
  const first = at([...news, ...untold(news, [ask], wait, { ...opts, now: 1000 })], 1000);
  const middle = at(untold([], [ask], wait, { ...opts, now: 1015 }), 1015);
  const end = at(untold([], [ask], wait, { ...opts, now: 1030 }), 1030);
  const after = at(untold([], [ask], wait, { ...opts, now: 1090 }), 1090);
  if (first + middle + end + after > 1) return `${first + middle + end + after} times`;
  return first ? 'at once' : middle ? 'inside the grace' : end ? 'after the grace' : after ? 'later' : 'not';
}
const off = async (w, slot) => sent(await askOn(w, slot), [w.dir], false);

// ── THE TABLE: the hook's rule, most specific first ───────────────────────────────────────────
const TABLE = [
  ['a worker of the master, nothing set: nobody is woken',         {},                                                                 'at once'],
  ['...the global notify-lead',                                    { global: true },                                                   'not'],
  ['...the project\'s notify-lead',                                { markers: ['notify-lead'] },                                       'not'],
  ['...the environment\'s, which only the hook can see',           { env: { CLAUDE_FLEET_NOTIFY_LEAD: '1' } },                         'not'],
  ['...its own notify-lead',                                       { markers: ['api-2.notify-lead'] },                                 'not'],
  ['...its own, over the project\'s off',                          { markers: ['api-2.notify-lead', 'notify-lead-off'] },              'not'],
  ['the project\'s off, over the global on',                       { global: true, markers: ['notify-lead-off'] },                     'at once'],
  ['the project\'s off, over the environment\'s on',               { env: { CLAUDE_FLEET_NOTIFY_LEAD: '1' }, markers: ['notify-lead-off'] }, 'at once'],
  ['its own off, over the global on',                              { global: true, markers: ['api-2.notify-lead-off'] },               'at once'],
  ['a sub-lead\'s child, nothing set: its sub-lead is woken',      { slot: 'api-7' },                                                  'not'],
  ['...the project\'s off',                                        { slot: 'api-7', markers: ['notify-lead-off'] },                    'at once'],
  ['...the sub-lead\'s off, over the project\'s on',               { slot: 'api-7', markers: ['api-lead.notify-lead-off', 'notify-lead'] }, 'at once'],
  ['...the sub-lead\'s on, over the project\'s off',               { slot: 'api-7', markers: ['api-lead.notify-lead', 'notify-lead-off'] }, 'not'],
  ['...the child\'s on, over the sub-lead\'s off',                 { slot: 'api-7', markers: ['api-7.notify-lead', 'api-lead.notify-lead-off'] }, 'not'],
  ['...the child\'s off, over the sub-lead\'s on',                 { slot: 'api-7', markers: ['api-7.notify-lead-off', 'api-lead.notify-lead'] }, 'at once'],
  ['a child whose sub-lead has stopped, nothing set',              { slot: 'api-9' },                                                  'at once'],
  ['...is the master\'s: the global on wakes it',                  { slot: 'api-9', global: true },                                    'not'],
  ['no master running, whatever is on',                            { sock: SOCKS.alone, slot: 'sc-2', global: true },                  'at once'],
  ['A WAKE THAT WAS TRIED AND FAILED',                             { global: true, send: 'fail' },                                     'after the grace'],
  ['...and one queued behind the lead\'s turn, not in it yet',     { global: true, send: 'queued' },                                   'after the grace'],
  ['...and one for a sub-lead that failed',                        { slot: 'api-7', send: 'fail' },                                    'after the grace'],
].map(([name, o, want]) => ({ name, want, w: world(o) }));
const typing = world({ sock: SOCKS.typing, slot: 'web-2', global: true });
const slow = world({ global: true, send: 'slow' });
const queue = [...TABLE.map(r => () => fire(r.w, 'Notification')), () => fire(typing, 'Notification').then(() => fire(typing, 'Notification', 'web-3')),
               () => fire(slow, 'Notification').then(() => fire(slow, 'PostToolUse'))];
await Promise.all(Array.from({ length: 6 }, async () => { for (let job; (job = queue.shift());) await job(); }));
// The wakes are detached: each row that should land is given time to, and the rest are read after.
for (let i = 0; i < 100 && PA.leadWake; i++) {
  let open = 0;
  for (const r of TABLE) if (r.want === 'not' && wake([r.w.dir], await askOn(r.w)) !== 'landed') open++;
  if (!open) break;
  await sleep(100);
}
await sleep(2500);                                          // the failed ones have retried, the slow one has sent
for (const r of TABLE) is(r.name, r.want, await off(r.w));
is('every dialog above, on a device with workers ON: at once, once', ['at once'],
   [...new Set(await Promise.all(TABLE.map(async r => sent(await askOn(r.w), [r.w.dir], true))))]);
const failed = TABLE.find(r => r.name.startsWith('A WAKE')).w;
is('the failed wake is in the lead\'s inbox too', true, /\tfailed\t/.test(fs.readFileSync(path.join(failed.dir, `${failed.sock}.inbox`), 'utf8')));

// ── a lead who is typing: not told yet, then told of both workers by the one wake that lands ──
is('the lead\'s box holds a half-typed message: not told yet', ['after the grace', 'after the grace'], [await off(typing), await off(typing, 'web-3')]);
tmux(SOCKS.typing, 'respawn-pane', '-k', '-t', 'master', show(EMPTY));
for (let i = 0; i < 80 && PA.leadWake; i++) { if (wake([typing.dir], await askOn(typing, 'web-3')) === 'landed') break; await sleep(100); }
is('...sent: the deferred wake names both, and speaks for both', ['not', 'not'], [await off(typing), await off(typing, 'web-3')]);

// ── a record speaks for the dialog it was written about, and only while that one is pending ──
is('a wake that landed after its dialog was answered says nothing about the next one', 'after the grace', await off(slow));
const told = TABLE.find(r => r.name === '...the global notify-lead').w;
const rec = path.join(told.dir, `${told.sock}.api-2.needyou.wake`), ask = await askOn(told);
is('ANOTHER dialog on the same session is not the one the lead was told of', 'after the grace', sent({ ...ask, line: 'permission · Bash command: something else' }, [told.dir], false));
is('...nor is one that could not be worded', 'after the grace', sent({ ...ask, line: '' }, [told.dir], false));
is('a fleet dir that cannot be read', 'after the grace', sent(ask, [path.join(T, 'not-there')], false));
const other = path.join(T, 'other'); fs.mkdirSync(other);
fs.writeFileSync(path.join(other, path.basename(rec)), `none${US}${ask.line}\n`);
is('two dirs that disagree: sent', 'at once', sent(ask, [told.dir, other], false));
fs.writeFileSync(path.join(other, path.basename(rec)), `maybe${US}${ask.line}\n`);
is('a word it does not know', 'after the grace', sent(ask, [other], false));
await fire(told, 'PostToolUse');
is('the dialog answered: its record is gone', [false, 'after the grace'], [fs.existsSync(rec), await off(told)]);

// ── who the switch was never about ──
const none = [path.join(T, 'not-there')];
is('the master\'s own dialog: at once', 'at once', sent({ ...ask, session: 'master' }, none, false));
is('a ghost\'s: at once', 'at once', sent({ ...ask, sock: 'cf-ghosts', session: 'scratch' }, none, false));

// ── between two scans, and at the keyboard ──
if (PA.untoldEvents) {
  const ev = { kind: 'permission', permission: true, project: 'acme-api', session: 'api-2', sock: SOCKS.up, tool: 'command' };
  const o = (now) => ({ worker, wake: () => '', grace: 30, now });
  let wait = new Map();
  PA.untoldEvents([ev], [ask], wait, o(0));
  is('answered inside the grace: nothing is sent', [0, 0], [PA.untoldEvents([], [], wait, o(5)).length, PA.untoldEvents([], [ask], wait, o(60)).length]);
  wait = new Map();
  PA.untoldEvents([ev], [ask], wait, o(0));
  is('replaced by a new dialog: the wait starts again as that one', [0, 0, 1],
     [PA.untoldEvents([ev], [ask], wait, o(20)).length, PA.untoldEvents([], [ask], wait, o(40)).length, PA.untoldEvents([], [ask], wait, o(50)).length]);
  // Held while he is at the keyboard, the copy for one device must not push out the other's.
  const step = (held, events, here, now, status = 'need-you') => S.holdStep(held, { events, here, now, hold: 600, readAt: 0, status: () => status });
  const held = step(step([], [ev], true, 0).held, [{ ...ev, untold: true }], true, 30).held;
  const out = step(held, [], false, 60).send;
  const each = (workers) => S.deviceSends([{ endpoint: 'e', workers }], out, { now: 60, debounce: 0, last: new Map(), worker }).due.flatMap(x => x.events).length;
  is('held at the keyboard, then released: one for a device with workers on, one for a device without', [1, 1], [each(true), each(false)]);
  is('...and an untold one whose dialog was declined meanwhile is not', 0, step(held, [], false, 60, 'ready').send.filter(e => e.untold).length);
}

// ── a dialog no device can take this scan ──
{
  const u = { kind: 'permission', permission: true, project: 'acme-api', session: 'api-2', sock: SOCKS.up, tool: 'command', untold: true };
  const late = (workers, last = 95) => S.deviceSends(workers.map((w, i) => ({ endpoint: `e${i}`, workers: w })), [u],
    { now: 100, debounce: 30, last: new Map(workers.map((_, i) => [`e${i}`, last])), worker }).late?.length;
  is('inside the burst window of the device it is for: held for the next scan', [1, 1], [late([false]), late([true, false])]);
  is('...taken by it now: not held', 0, late([false], 0));
  is('the last device with workers off turned them on: dropped, not held again on every scan', [0, 0], [late([true]), late([true, true])]);
}

killTmux(T);
await sleep(1500);                                          // the detached retries see their fleet gone and end
console.log(rows.join('\n'));
process.exit(0);
