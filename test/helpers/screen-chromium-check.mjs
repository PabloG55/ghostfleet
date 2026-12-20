#!/usr/bin/env node
// test/helpers/screen-chromium-check.mjs — Enter in a chat app built on Chromium, BEHIND the person's
// window, on a real Windows desktop: the helper (lib/screen/) driven through the same Screen a ghost's
// tool uses (lib/ghost-screen.mjs), every press asked of the guard's own screenDecide in this process.
//
// Run by .github/workflows/screen-windows.yml on windows-latest, beside screen-chromium-probe.mjs, which
// measures every way a key can reach such a page; this holds the one the helper uses. The stand-in chat
// (screen-chat.html) is opened in a Chromium browser's app window and, when CHAT_ELECTRON names an
// electron.exe, in an Electron window, and the stand-in's -Cover window (screen-standin.ps1) sits over
// it with the foreground, the way the person's own work would.
//
// TWO LAYOUTS, because Chromium behaves differently in them. PARTLY covered, the page is drawn and its
// accessibility tree follows it: the helper's keys go from behind, only into the field that has the
// page's focus, and an Enter is read by what it did to that field. WHOLLY covered, Chromium stops
// drawing the window and the tree stops where the page was last drawn (measured by this check: a focus
// the page moved, and a text it set, were not in the tree after six seconds, after a look at the window,
// or while the window was told it was active). There the helper does not send keys at all, says why,
// and the owner is asked once for the person's hands, which bring it forward.
//
// THE PAGE IS SERVED BY THIS CHECK and opened with ?report. The helper judges a press by whether the
// window changed, its title included, so the probe's page, whose title counts every keydown, would
// make any key look like it worked. Here the title never changes: the helper sees what a real chat app
// shows (the box, the messages sent), and the page tells this check what really reached it by POST.
// The check sets each row up through the page's own long poll, never by pressing anything in it.
//
// EVERY ROW IS NAMED BEFORE ANYTHING RUNS, for each app; one that never ran is NOT RUN and fails.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const H = path.join(ROOT, 'test/helpers');
const S = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-screen.mjs')).href);
const GG = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-guard.mjs')).href);
const TITLE = 'Stand-in chat', COVER = 'Stand-in cover';
// The person's window (screen-standin.ps1 -Cover) is at 60,80, 640x460. WHOLE is wholly under it;
// PART has its right and lower parts out from under it, and its middle under it.
const WHOLE = { x: 100, y: 120, w: 480, h: 380 };
const PART = { x: 400, y: 200, w: 520, h: 420 };
const middle = (L) => [L.x + Math.round(L.w / 2), L.y + Math.round(L.h / 2)];

const targets = [];
const browser = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(f => fs.existsSync(f));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-check-'));
if (browser) {
  targets.push({ label: 'browser app window', start: (url) => spawn(browser, [`--app=${url}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', `--window-position=${WHOLE.x},${WHOLE.y}`, `--window-size=${WHOLE.w},${WHOLE.h}`], { stdio: 'ignore' }) });
}
const electron = process.env.CHAT_ELECTRON;
if (electron && fs.existsSync(electron)) {
  targets.push({ label: 'Electron window', start: (url) => spawn(electron, [path.join(H, 'screen-chat-electron.cjs')], { stdio: 'ignore',
    env: { ...process.env, CHAT_URL: url, CHAT_X: String(WHOLE.x), CHAT_Y: String(WHOLE.y), CHAT_W: String(WHOLE.w), CHAT_H: String(WHOLE.h) } }) });
}

const ROW = {
  hello: 'the helper compiles and starts, in its self-test mode, on a desktop a person could be signed in at',
  any: 'there is a Chromium app to try: a browser\'s app window, and Electron when the workflow installed it',
};
const PER = {
  open: 'partly covered: the chat page is open behind the person\'s window, which has the foreground and is over the app\'s middle, and the page is drawn',
  held: 'partly covered: Enter in its message box is held as one whose effect cannot be read, exactly as before, and nothing reaches the page',
  sent: 'partly covered: with Unknown switched off, Enter by the box\'s name sends the message in the background, judged done: one keydown at the box, and the box is empty',
  kept: 'partly covered: … the person\'s window kept the foreground and stayed over the app, the cursor never moved, and nobody was asked for their hands',
  found: 'partly covered: the windows tool lists the app once, by the handle the Enter went to, and its title finds that same window: the filter on which windows a person could use did not move where the keys go',
  byWindow: 'partly covered: Enter into what has the focus in the window: the guard is shown the box, not the window, and it sends',
  backspace: 'partly covered: Backspace in the background takes one character and sends nothing',
  plain: 'partly covered: where Enter is the editor\'s line break it makes one, and the ghost is told the text is still in the box and not to ask the person',
  elsewhere: 'partly covered: with the page\'s focus on another element, Enter is not sent there: the background says why, and the owner is asked for the person\'s hands',
  hands: 'partly covered: allowed once, the person\'s keyboard puts the focus back in the box the guard was shown and sends with one Enter a page reads by key and by code; the answer hands nothing back',
  handsStayed: 'partly covered: with the hands already allowed, an Enter that is a line break is said to have left the text in the box, and nobody is asked again',
  wholeOpen: 'wholly covered: the person\'s window has the foreground and is over all of the app, whose page is hidden',
  wholeRefused: 'wholly covered: no key is sent from behind, the helper says the window cannot be seen, the owner is asked once for the person\'s hands, and nothing reaches the page',
  wholeHands: 'wholly covered, allowed once: brought forward, the focus the page had moved away is put back in the box the guard was shown, and one Enter sends; the answer hands nothing back',
};
// One Enter, as the page saw it (screen-chat.html's kd): its key and its code both Enter, at the box,
// trusted, with the page's document focused. Without a scan code the person's keyboard gave an Enter
// whose code was empty, which a page that asks for e.code === 'Enter' never sends on.
const HANDS_KEY = 'Enter/Enter/bF';
const ROWS = [...Object.values(ROW), ...targets.flatMap(t => Object.values(PER).map(r => `${t.label}: ${r}`))];
// What was measured on the way, beside the rows: said in the summary, never a failure by itself.
const measured = [];
const results = new Map();
function is(name, want, got, note) {
  if (!ROWS.includes(name)) throw new Error(`a row nobody declared: ${name}`);
  results.set(name, { ok: JSON.stringify(want) === JSON.stringify(got), want, got, note });
}

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 5000) { for (let t = 0; t < ms; t += 100) { const v = await f(); if (v) return v; await wait(100); } return f(); }
const text = (r) => (r?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
const near = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;
const PS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
const kill = (p) => { if (p?.pid && p.exitCode === null) spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(p.pid)], { stdio: 'ignore' }); };

// ── the page's server: the page itself, what it says happened, and what it is to do next ──
let page = null, seq = -1, run = '';
const queue = [];
let waiter = null;
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/screen-chat.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(H, 'screen-chat.html')));
  } else if (req.method === 'POST' && req.url === '/state') {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => {
      try { const st = JSON.parse(b); if (st.run === run && st.seq > seq) { seq = st.seq; page = st; } } catch {}
      res.writeHead(204); res.end();
    });
  } else if (req.method === 'GET' && req.url === '/cmd') {
    const give = (c) => { if (!res.writableEnded) { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(c)); } };
    if (queue.length) { give(queue.shift()); return; }
    const mine = (c) => { clearTimeout(t); waiter = null; give(c); };
    const t = setTimeout(() => mine({ do: 'none' }), 15000);
    waiter = mine;
    // A page that went away (its app closed) leaves no one to take the next order.
    res.on('close', () => { if (waiter === mine) { clearTimeout(t); waiter = null; } });
  } else { res.writeHead(404); res.end(); }
});
const order = (what) => { const c = typeof what === 'string' ? { do: what } : what; if (waiter) waiter(c); else queue.push(c); };
await new Promise(r => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/screen-chat.html?report`;

let real = null, app = null, cover = null, mover = null;
// THE CHECK'S OWN WAY TO MOVE THE APP between the layouts, without activating it or changing its place
// in the z-order (SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER): the helper has no such thing.
const MOVER = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Mv {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
}
'@
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split(' ')
  $ok = [Mv]::SetWindowPos([IntPtr][long]$p[0], [IntPtr]::Zero, [int]$p[1], [int]$p[2], [int]$p[3], [int]$p[4], 0x214)
  [Console]::Out.WriteLine("$ok"); [Console]::Out.Flush()
}
`;
function startMover() {
  const f = path.join(tmp, 'move.ps1');
  fs.writeFileSync(f, MOVER);
  const p = spawn('powershell.exe', [...PS, f], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  const waiting = [];
  p.stdout.on('data', d => { out += d; let i; while ((i = out.indexOf('\n')) >= 0) { const l = out.slice(0, i).trim(); out = out.slice(i + 1); const w = waiting.shift(); if (w) w(l); } });
  const next = () => new Promise(r => { waiting.push(r); });
  const ready = Promise.race([next(), wait(60000).then(() => 'timeout')]);
  return { ready, proc: p, move: async (hwnd, L) => { const r = next(); p.stdin.write(`${hwnd} ${L.x} ${L.y} ${L.w} ${L.h}\n`); return Promise.race([r, wait(5000).then(() => 'timeout')]); } };
}
const hardStop = setTimeout(() => { report('it did not finish in 15 minutes'); }, 15 * 60000);

async function main() {
  if (process.platform !== 'win32') return 'this check runs on Windows only';
  is(ROW.any, true, targets.length > 0);
  const cmd = S.helperCommand({ platform: 'win32', selfTest: true });
  real = new S.Helper(cmd, { timeoutMs: 30000, startMs: 120000 });
  const ops = [];
  const helper = { get running() { return real.running; }, request: (op, args = {}, o) => { ops.push({ op, ...args }); return real.request(op, args, o); }, close: () => real.close() };
  const h = await helper.request('hello');
  is(ROW.hello, [true, true, true], [h.ok, h.selfTest, h.interactive]);
  if (!h.ok) return `the helper did not start: ${h.text}${real.err ? ` / ${real.err.trim().slice(-600)}` : ''}`;
  if (!h.interactive) return 'no one is signed in at this runner\'s desktop';
  const mv = startMover();
  mover = mv.proc;
  if (await mv.ready !== 'ready') return 'the check\'s own window mover did not start';
  for (const T of targets) {
    const stopped = await one(T, helper, ops, mv);
    kill(cover); kill(app);
    cover = app = null;
    await wait(1500);
    if (stopped) return `${T.label}: ${stopped}`;
  }
  return null;
}

// One app, every row. The guard is asked as the server would ask it; `owner` is the owner's answer
// to the next request for the person's hands.
async function one(T, helper, ops, mv) {
  const R = Object.fromEntries(Object.entries(PER).map(([k, v]) => [k, `${T.label}: ${v}`]));
  let guard = {}, owner = null;
  const asked = [];
  const check = (req) => {
    if (req.did) return { verdict: 'allow' };
    const d = GG.screenDecide(req, guard);
    asked.push({ req, verdict: d.verdict, reasons: d.acts?.[0]?.reasons || [] });
    if (d.verdict === 'allow') return { verdict: 'allow' };
    if (req.action === 'hands' && owner) { const by = owner; owner = null; return { verdict: 'allow', by }; }
    return { verdict: 'hold', reason: `held (${(d.acts?.[0]?.reasons || []).join(', ')}): nothing was done` };
  };
  // A Screen per layout: a grant of the person's hands lasts until the ghost is done.
  const slug = T.label.replace(/\W+/g, '-');
  let screen = new S.Screen({ helper, check, name: 'Steady Heron', turnFile: path.join(tmp, `turn-${slug}-part`) });
  const call = (tool, args) => screen.call(tool, args);
  const opsSince = (n, ...names) => ops.slice(n).filter(o => names.includes(o.op));
  const handsAsked = (from) => asked.slice(from).filter(x => x.req.action === 'hands').length;
  const state = () => helper.request('state');
  const ready = (snd, focus = 'box') => until(() => page && page.box === 'hola' && page.kd.length === 0 && page.snd === snd && page.focus === focus, 10000);
  async function setUp(snd, focusSend = false) {
    order(snd ? 'reset' : 'plain');
    if (!await ready(snd)) return false;
    if (!focusSend) return true;
    order('focus-send');
    return ready(snd, 'send');
  }
  const coverUp = async () => {
    kill(cover);
    fs.rmSync(path.join(tmp, 'cover-ready.txt'), { force: true });
    cover = spawn('powershell.exe', [...PS, path.join(H, 'screen-standin.ps1'), '-Out', tmp, '-Cover'], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (!await until(() => fs.existsSync(path.join(tmp, 'cover-ready.txt')), 60000)) return false;
    await wait(800);
    return true;
  };
  const findBox = async (ms) => {
    const t0 = Date.now();
    const r = await until(async () => { const x = await helper.request('resolve', { name: 'Message', window: TITLE }); return x.ok ? x : null; }, ms);
    return r ? Date.now() - t0 : null;
  };
  const treeOf = async () => {
    const t = await helper.request('tree', { window: TITLE, depth: 12, max: 60 });
    return t.ok ? (t.elements || []).map(e => `${'  '.repeat(e.depth || 0)}${e.type} "${e.name || ''}"`).join('\n') : t.text;
  };
  const focusSays = async () => { const f = await helper.request('focused', { window: TITLE }); return f.ok ? `${f.target.type} "${f.target.name}"` : `nothing (${f.text})`; };
  const valueSays = async () => { const t = await helper.request('tree', { window: TITLE, depth: 16, max: 120 }); const e = (t.elements || []).find(x => x.name === 'Message'); return e ? e.value : '(no box)'; };

  // ── the app, wholly covered before anything reads it ──
  page = null; seq = -1; queue.length = 0; run = slug;
  app = T.start(`${URL_}&run=${run}`);
  if (!await until(() => page, 45000)) return 'the page never reported';
  if (!await setUp(true)) return `the page did not reset: ${JSON.stringify(page)}`;
  const chat = await until(async () => ((await helper.request('windows')).windows || []).find(x => (x.title || '').startsWith(TITLE)), 20000);
  if (!chat) return 'no window\'s title has the chat page\'s';
  if (!await coverUp()) return 'the covering window did not open';
  await wait(1500);
  // A Chromium page builds its accessibility tree when something first asks for it, and a page that is
  // not drawn builds none: measured, so that the day it changes is seen.
  const firstMs = await findBox(5000);
  measured.push(`${T.label}: wholly covered before anything read it, its box was ${firstMs === null ? 'not found in 5 s' : `found after ${firstMs} ms`}`
    + (firstMs === null ? `; what the window showed:\n${await treeOf()}` : ''));

  // ── PARTLY COVERED ──
  if (await mv.move(chat.handle, PART) !== 'True') return 'the app could not be moved out from under the person\'s window';
  await wait(1500);
  const partMs = await findBox(10000);
  if (partMs === null) return `with part of it showing, the page's box cannot be found; what the window showed:\n${await treeOf()}`;
  const cw = ((await helper.request('windows')).windows || []).find(x => x.title === COVER) || {};
  let centre = middle(PART);
  const st0 = await state();
  let cursor0 = st0.cursor;
  // Over the app is the person's window, at the app's own middle: in front is not enough, since a
  // window can be raised over another without taking the foreground.
  const covered = async () => {
    const s = await state();
    const at = await helper.request('resolve', { x: centre[0], y: centre[1] });
    return { front: s.foreground === cw.handle, over: at.window?.title === COVER, cursor: near(s.cursor, cursor0) };
  };
  const still = { front: true, over: true, cursor: true };
  const c0 = await covered();
  is(R.open, [true, still, 'visible'], [!!cw.handle, c0, page.vis], JSON.stringify({ foreground: st0.foreground, cover: cw.handle, chat: chat.handle, page }));
  if (!c0.front) return 'the person\'s window does not have the foreground';

  // How closely the tree follows the page while part of it shows: measured, not asserted.
  {
    const caught = async (say, want, ms) => { const t0 = Date.now(); let last = ''; for (;;) { last = await say(); if (want(last)) return { ms: Date.now() - t0, last }; if (Date.now() - t0 > ms) return { ms: null, last }; await wait(100); } };
    const lag = async (what, change, say, want) => {
      await change();
      const r = await caught(say, want, 6000);
      measured.push(`${T.label}, partly covered: ${what} ${r.ms === null ? `NOT within 6 s (it said ${JSON.stringify(r.last)})` : `after ${r.ms} ms`}`);
    };
    await lag('the page moved its focus to Send; the tree said so', async () => { order('focus-send'); await until(() => page.focus === 'send', 5000); }, focusSays, (x) => x.includes('"Send"'));
    await lag('the page set the box to "hola mundo"; the tree said so', async () => { order({ do: 'text', text: 'hola mundo' }); await until(() => page.box === 'hola mundo', 5000); },
      valueSays, (x) => /^hola mundo\s*$/.test(x || ''));
    await lag('the page put "hola" and its focus back in the box; the tree said so', async () => { order('reset'); await until(() => page.box === 'hola' && page.focus === 'box', 5000); },
      focusSays, (x) => x.includes('"Message"'));
  }

  // ── held, as before ──
  if (!await setUp(true)) return 'the page did not reset';
  const enter = { name: 'Message', window: TITLE, keys: ['enter'] };
  let n = ops.length, a = asked.length;
  const h1 = await call('type', enter);
  await wait(1000);
  is(R.held, [true, 'hold', ['unknown'], 'enter', [], 0, 0],
     [!!h1.isError, asked[a]?.verdict, asked[a]?.reasons, GG.screenAct(asked[a]?.req || {}).key, opsSince(n, 'bg', 'click', 'type'), page.kd.length, page.sent.length], text(h1));

  // ── sent, in the background ──
  guard = { screen: { unknown: false } };
  n = ops.length; a = asked.length;
  const s1 = await call('type', enter);
  await until(() => page.sent.length === 1, 5000);
  const k1 = await covered();
  const unclear = (r) => /nothing in the window changed that could be read/.test(text(r));
  is(R.sent, [false, true, false, ['hola'], 'keydown', '', 1, false],
     [!!s1.isError, text(s1).startsWith(`Pressed enter in "Message" in "${chat.title}" in the background, by message WM_ACTIVATE`), unclear(s1), page.sent, page.via, page.box,
      page.kd.filter(k => k.startsWith('Enter/Enter/b')).length, text(s1).includes(S.STAYED)], `${text(s1)} / ${JSON.stringify(page)}`);
  is(R.kept, [still, [], 0], [k1, opsSince(n, 'click', 'type'), handsAsked(a)], JSON.stringify(opsSince(n, 'bg')));
  // THE WINDOW THE KEYS WENT TO is the one a title finds and the windows list gives: the send path takes
  // the handle resolve reads off the field, and the lookup by title must name that window and no other.
  const sentTo = opsSince(n, 'bg').at(-1)?.handle;
  const listed = text(await call('windows', {}));
  const mine = listed.split('\n').filter(l => l.includes(`"${chat.title}"`));
  const byTitle = await helper.request('focus', { window: TITLE });
  is(R.found, [chat.handle, 1, true, chat.handle], [sentTo, mine.length, !!mine[0]?.includes(`handle ${sentTo}:`), byTitle.window?.handle], `${listed} / ${byTitle.text || ''}`);

  // ── by window: the field that has the focus, as the guard is shown it ──
  if (!await setUp(true)) return 'the page did not reset';
  a = asked.length;
  const w1 = await call('type', { window: TITLE, keys: ['enter'] });
  await until(() => page.sent.length === 2, 5000);
  const shown = asked[a]?.req?.target || {};
  is(R.byWindow, [false, 'Message', 'Edit', true, 2, '', still],
     [!!w1.isError, shown.name, shown.type, shown.editable, page.sent.length, page.box, await covered()], `${text(w1)} / ${JSON.stringify(shown)}`);

  // ── another key ──
  if (!await setUp(true)) return 'the page did not reset';
  const b1 = await call('type', { name: 'Message', window: TITLE, keys: ['backspace'] });
  await until(() => page.box === 'hol', 5000);
  is(R.backspace, [false, 'hol', 2, still], [!!b1.isError, page.box, page.sent.length, await covered()], `${text(b1)} / ${JSON.stringify(page)}`);

  // ── a line break, said so ──
  if (!await setUp(false)) return 'the page did not reset';
  const p1 = await call('type', enter);
  await until(() => page.nl >= 1, 5000);
  is(R.plain, [false, 1, 2, true, still], [!!p1.isError, page.nl, page.sent.length, text(p1).endsWith(S.STAYED), await covered()], `${text(p1)} / ${JSON.stringify(page)}`);
  measured.push(`${T.label}, partly covered: after the line break the page's box held ${JSON.stringify(page.box)}, and the tree said ${JSON.stringify(await valueSays())}`);

  // ── the focus elsewhere in the page: not there, and the owner is asked ──
  if (!await setUp(true, true)) return `the page did not move its focus: ${JSON.stringify(page)}`;
  await until(async () => (await focusSays()).includes('"Send"'), 3000);
  n = ops.length; a = asked.length;
  const e1 = await call('type', enter);
  await wait(1000);
  is(R.elsewhere, [true, true, 1, 0, 2, [], still],
     [!!e1.isError, /does not have the focus in its window/.test(text(e1)), handsAsked(a), page.kd.length, page.sent.length, opsSince(n, 'click', 'type'), await covered()], text(e1));

  // ── the owner allows the person's hands once ──
  owner = 'once';
  n = ops.length; a = asked.length;
  const box = await helper.request('resolve', { name: 'Message', window: TITLE });
  const g1 = await call('type', enter);
  await until(() => page.sent.length === 3, 5000);
  is(R.hands, [false, true, 3, 'keydown', '', 'box', [HANDS_KEY], [box.target?.runtimeId], false, 1],
     [!!g1.isError, /with the person's mouse and keyboard \(allowed once by the owner\)/.test(text(g1)), page.sent.length, page.via, page.box, page.focus, page.kd,
      opsSince(n, 'type').map(o => o.expect), /themselves|yourself|press it/i.test(text(g1)), handsAsked(a)], `${text(g1)} / ${JSON.stringify(page)}`);

  // ── allowed already: a line break is said so, and nobody is asked ──
  if (!await setUp(false, true)) return `the page did not move its focus: ${JSON.stringify(page)}`;
  a = asked.length;
  const g2 = await call('type', enter);
  await until(() => page.nl >= 1, 5000);
  is(R.handsStayed, [false, 1, 3, true, 0],
     [!!g2.isError, page.nl, page.sent.length, text(g2).endsWith(S.STAYED), handsAsked(a)], `${text(g2)} / ${JSON.stringify(page)}`);
  await call('done', {});
  screen.close();

  // ── WHOLLY COVERED ──
  // The box has the page's focus while the page is drawn, so the tree says so; then the app goes wholly
  // under the person's window, and only then does the page move its focus to Send. A tree that stopped
  // with the page still says the box has it.
  screen = new S.Screen({ helper, check, name: 'Steady Heron', turnFile: path.join(tmp, `turn-${slug}-whole`) });
  guard = { screen: { unknown: false } };
  owner = null;
  if (!await setUp(true)) return 'the page did not reset';
  await until(async () => (await focusSays()).includes('"Message"'), 3000);
  if (await mv.move(chat.handle, WHOLE) !== 'True') return 'the app could not be moved under the person\'s window';
  if (!await coverUp()) return 'the covering window did not open again';
  await wait(2500);
  centre = middle(WHOLE);
  const st1 = await state();
  cursor0 = st1.cursor;
  const cw2 = ((await helper.request('windows')).windows || []).find(x => x.title === COVER) || {};
  cw.handle = cw2.handle;
  const c1 = await covered();
  is(R.wholeOpen, [true, still, 'hidden'], [!!cw2.handle, c1, page.vis], JSON.stringify({ foreground: st1.foreground, cover: cw2.handle, page }));
  order('focus-send');
  await until(() => page.focus === 'send', 5000);
  await wait(1000);
  measured.push(`${T.label}, wholly covered: the page moved its focus to Send, and a second later the tree said ${await focusSays()}`);
  const sent0 = page.sent.length;
  n = ops.length; a = asked.length;
  const x1 = await call('type', enter);
  await wait(1000);
  is(R.wholeRefused, [true, true, 1, 0, sent0, [], still],
     [!!x1.isError, /the window is wholly covered/.test(text(x1)), handsAsked(a), page.kd.length, page.sent.length, opsSince(n, 'click', 'type'), await covered()], `${text(x1)} / ${JSON.stringify(page)}`);
  owner = 'once';
  a = asked.length;
  const x2 = await call('type', enter);
  await until(() => page.sent.length === sent0 + 1, 5000);
  is(R.wholeHands, [false, true, sent0 + 1, 'keydown', '', 'box', [HANDS_KEY], false, 1],
     [!!x2.isError, /with the person's mouse and keyboard \(allowed once by the owner\)/.test(text(x2)), page.sent.length, page.via, page.box, page.focus,
      page.kd, /themselves|yourself|press it/i.test(text(x2)), handsAsked(a)], `${text(x2)} / ${JSON.stringify(page)}`);
  await call('done', {});
  screen.close();
  return null;
}

let reported = false;
function report(stopped) {
  if (reported) return;
  reported = true;
  clearTimeout(hardStop);
  let bad = 0;
  const lines = [];
  const md = ['| | row |', '|---|---|'];
  for (const name of ROWS) {
    const r = results.get(name);
    const mark = !r ? 'NOT RUN' : r.ok ? 'ok' : 'FAIL';
    if (mark !== 'ok') bad++;
    lines.push(`${mark.padEnd(7)} ${name}`);
    if (r && !r.ok) lines.push(`        want ${JSON.stringify(r.want)}\n        got  ${JSON.stringify(r.got)}${r.note ? `\n        note ${String(r.note).replace(/\n/g, '\n             ')}` : ''}`);
    md.push(`| ${mark === 'ok' ? '✅' : mark === 'FAIL' ? '❌' : '⏹ not run'} | ${name.replace(/\|/g, '\\|')} |`);
  }
  if (stopped) lines.push(`stopped early: ${stopped}`);
  if (measured.length) lines.push('measured on the way:', ...measured.map(m => `  ${m.replace(/\n/g, '\n    ')}`));
  if (real?.err?.trim()) lines.push(`helper stderr: ${real.err.trim().slice(-1500)}`);
  lines.push(`${ROWS.length} rows, ${bad} failed or not run`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const notes = measured.length ? `\nMeasured on the way:\n\n${measured.map(m => `- ${m.split('\n')[0]}${m.includes('\n') ? `\n\n\`\`\`\n${m.split('\n').slice(1).join('\n')}\n\`\`\`` : ''}`).join('\n')}\n` : '';
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Enter in a chat app built on Chromium, behind the person's window\n\n${stopped ? `Stopped early: ${stopped}\n\n` : ''}${md.join('\n')}\n${notes}`); } catch {}
  }
  try { real?.close(); } catch {}
  kill(cover); kill(app); kill(mover);
  server.close();
  process.exitCode = bad ? 1 : 0;
  setTimeout(() => process.exit(bad ? 1 : 0), 4000).unref();
}

main().then((stopped) => report(stopped), (e) => report(`${e.stack || e}`));
