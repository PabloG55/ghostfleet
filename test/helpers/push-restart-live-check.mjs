#!/usr/bin/env node
// test/helpers/push-restart-live-check.mjs — what rings when fleet-serve looks again after a gap, and what does
// not (docs/mobile.md §9, lib/push-state.mjs), through two real paired fleet-serves that are stopped, killed,
// put to sleep and started again:
//
//     node test/helpers/push-restart-live-check.mjs [root]     one "name <US> want <US> got" row each
//
// "laptop" has the subscriptions, "vm" is paired with it. The rule and the file by themselves are rows of
// push-state-check.mjs.
//   Two halves, each with a pair of servers of its own, run side by side: most of this is waiting.
import './isolated.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HALF = process.env.PUSH_RESTART_HALF;
if (!HALF) {
  const half = (n) => new Promise((resolve) => {
    let out = '';
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env: { ...process.env, PUSH_RESTART_HALF: n }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.setEncoding('utf8').on('data', d => { out += d; }); p.on('close', code => resolve({ out, code }));
  });
  const done = await Promise.all([half('gaps'), half('sends')]);
  process.stdout.write(done.map(d => d.out).join(''));
  process.exitCode = done.some(d => d.code !== 0) ? 1 : 0;
} else {
const { ROOT, T, apple, is, sleep, until, read, put, now, later, learned, desk, host, client, pair, browser, setApple, finish } = await import('./paired-serves.mjs');

const SECRET = 'pay the acme-web invoice', APP = 'a1'.repeat(32), DAY = 86400;
const rec = (h, project, slot, status, more = {}) => put(path.join(h.fleet, `${project}-${slot}.json`), JSON.stringify({ session_id: `${project}-${slot}`, sock: `cf-${project}`, slot, cwd: '/x', status, ts: now(), ...more }));
//   `age`: a turn's items have the time it began, which can be long before they are in the file.
const led = (h, project, n, age = 0) => put(path.join(h.fleet, `${project}-master.ledger`), JSON.stringify({ v: 1, seq: 9, items: Array.from({ length: n }, (_, k) => ({ id: String(k + 1), text: `${SECRET} ${k}`, at: (now() - age) * 1000, state: 'open', source: 'question', turnId: 't1', plain: { text: SECRET, at: now() * 1000, by: 'judge' } })), turns: {} }));
const tmux = (...a) => spawnSync('tmux', ['-u', ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '', TMUX_TMPDIR: T } });
const pane = (sock, name, file) => tmux('-L', sock, '-f', '/dev/null', 'new-session', '-d', '-s', name, '-x', '110', '-y', '50', `cat '${file}'; sleep 900`);
const signedOut = (sock, name) => pane(sock, name, path.join(T, 'signed-out.txt')), DIALOG = fileURLToPath(new URL('../fixtures/claude-permission-bash.txt', import.meta.url));
const drawn = (sock, name) => until(() => /Do you want/.test(tmux('-L', sock, 'capture-pane', '-p', '-t', name).stdout));
let ids = 0;
const hold = (h, slug) => h.ghost(slug, (m) => { const id = (++ids).toString(16).padStart(12, 'a'); m.holds.push({ id, at: now(), fp: id, tool: 'Bash', acts: [{ kind: 'shell', label: SECRET }] }); });
const secret = (h, name) => spawnSync(process.execPath, ['--input-type=module', '-e', `const S = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'secrets.mjs')).href)}); S.createRequest(S.secretDir(), { name: ${JSON.stringify(name)}, why: ${JSON.stringify(SECRET)}, session: 'api-1', sock: 'cf-acme-api' });`], { env: h.env });

// The way to the browser's push service, which can be closed, or hold what is sent.
const gate = { shut: false, hold: false, port: 0, tries: 0 };
const door = net.createServer((a) => {
  a.on('error', () => {}); gate.tries++; if (gate.shut) return void a.destroy(); if (gate.hold) { gate.held = (gate.held || 0) + 1; return; }
  const b = net.connect(gate.port, '127.0.0.1'); b.on('error', () => {}); a.pipe(b); b.pipe(a);
});
await new Promise(r => door.listen(0, '127.0.0.1', r)); door.unref();

try {
  desk(false); put(path.join(T, 'signed-out.txt'), 'Not logged in · Please run /login\n❯ \n');
  const A = await host('laptop', ['acme-api', 'acme-web']), B = await host('vm', ['toolbox']), FILE = path.join(T, 'laptop', 'serve-push-state.json');
  for (const g of ['swift-wren', 'calm-finch', 'steady-heron']) A.ghost(g);
  B.ghost('amber-otter');
  rec(A, 'acme-api', 'master', 'ready'); led(A, 'acme-api', 1);
  const lost = path.join(A.fleet, 'cf-acme-api.needyou.undelivered'), notice = path.join(A.fleet, 'accounts.notify');
  for (const f of [lost, notice]) put(f, '{}\n');
  for (let k = 1; k <= 10; k++) { rec(A, 'acme-api', `api-${k}`, 'working'); rec(B, 'toolbox', `w-${k}`, 'working'); }
  await Promise.all([A.start(), B.start()]);
  const tablet = await client(A, 'tablet'), phone = await client(A, 'phone'); await pair(A, B);
  const desktop = await browser('desktop'), sub = desktop.sub(); gate.port = Number(new URL(sub.endpoint).port);
  const site = { ...sub, endpoint: sub.endpoint.replace(`:${gate.port}`, `:${door.address().port}`), workers: true };
  is('control: a browser is subscribed', 201, (await tablet.api(A.base, 'POST', '/api/push/subscribe', site)).status);

  let seen = 0;
  const say = (p) => `${p.n} ${p.kind}: ${(p.sessions || []).map(s => (s.server && s.server !== 'Claude account' ? `${s.session} (${s.server})` : s.session)).sort().join(' ')}`;
  // What rang since the last look, once `n` are there and it has been quiet.
  const rang = async (n = 1, settle = 1500, ms = 9000) => { await until(() => desktop.got().length >= seen + n, ms); await sleep(settle); const g = desktop.got().slice(seen); seen += g.length; return g.map(say); };
  const none = (ms = 3500) => rang(0, ms);
  // Long enough for what this machine finds at its first look after a restart, and shown red at that length. NOT
  // for what a paired machine has to be asked for again: it is asked every three seconds.
  const LOOKED = 2500;
  const restart = async (h, between = () => {}) => { await h.stop(); await between(); await h.start(); };
  const tune = (more) => { const c = JSON.parse(read(A.config)); Object.assign(c.push, more); put(A.config, JSON.stringify(c)); };
  is('control: nothing rings for what was there before', [], await none(2500));

  if (HALF === 'gaps') {
  // ── told once, whatever it is, and however often fleet-serve starts ───────
  for (const k of [1, 2]) rec(A, 'acme-api', `api-${k}`, 'need-you');
  // Two more, whose mod says when the dialog came up. A minute later Claude's reminder writes the record again.
  const up = now(), dialog = (h, project, slot, more = {}) => rec(h, project, slot, 'need-you', { source: 'mod', state: 'need-you', mod: { pid: process.pid, at: up * 1000, hb: (up + 30 * DAY) * 1000 }, ...more });
  const remind = () => { dialog(A, 'acme-api', 'rem-1', { status: 'ready', ts: now() }); dialog(B, 'toolbox', 'rem-2', { status: 'ready', ts: now() }); };
  dialog(A, 'acme-api', 'rem-1'); dialog(B, 'toolbox', 'rem-2');
  rec(B, 'toolbox', 'w-1', 'need-you'); await rang(1, 2500);
  signedOut('cf-acme-api', 'out-1'); signedOut('cf-toolbox', 'out-2'); secret(A, 'ACME_KEY'); secret(B, 'VM_KEY'); hold(A, 'swift-wren'); hold(B, 'amber-otter');
  A.ghost('calm-finch', (m) => { m.crashed = { at: now(), n: 3, tail: [] }; }); A.ghost('steady-heron', (m) => { m.signin = { at: now(), why: 'x' }; });
  const login = 'ab'.repeat(16); put(path.join(A.fleet, 'logins', `${login}.json`), JSON.stringify({ id: login, sock: 'cf-acme-api', session: 'api-3', kind: 'loopback', server: 'acme-mcp', provider: 'example.com', created: Date.now(), expires: Date.now() + 30 * DAY * 1000, port: 9, path: '/cb', state: 'x' }));
  await until(() => desktop.got().slice(seen).reduce((n, p) => n + p.n, 0) >= 9, 20000);
  is('control: two sign-ins on panes, one to a server, two secrets, two held acts, a crashed ghost and one signed out ring', 9, desktop.got().slice(seen).reduce((n, p) => n + p.n, 0));
  await none(2500); await restart(A); const r1 = await none(LOOKED); await restart(A);
  is('...and none of them again after a restart, nor after another', [[], []], [r1, await none(LOOKED)]);
  // What a ghost learned is put in here, so that one restart of the paired machine, which is asked again only
  // after ten seconds, says of it and of all the rest that nothing rings twice.
  await restart(A, () => { learned(A, 'swift-wren', SECRET); learned(B, 'amber-otter', SECRET); });
  is('what a ghost here learned and what one there did, told while fleet-serve was away', ['2 answer: amber-otter swift-wren'], await rang());
  await restart(A); const l1 = await none(LOOKED); await restart(B, () => sleep(1500));
  is('...once, whichever of the two starts again, and none of the others again when the paired machine was away', { 'after a restart here': [], 'after the paired machine was away': [] }, { 'after a restart here': l1, 'after the paired machine was away': await none(12000) });
  await later(50); rec(A, 'acme-api', 'api-2', 'need-you'); rec(B, 'toolbox', 'w-1', 'need-you'); await sleep(2500); await restart(A);
  is('...nor a session whose record was written again while it waited', [], await none(LOOKED));
  await restart(A, () => { remind(); }); is("...nor for Claude's reminder a minute into the same dialog, here or on the paired machine", [], await none(LOOKED));

  // ── an install, with him at the desk ──────────────────────────────────────
  desk(true); await later(6);
  await restart(A, () => rec(A, 'acme-api', 'api-4', 'need-you')); const at = await none(LOOKED);
  desk(false); await later(6);
  is('three sessions wait that he was told about, a fourth begins to while fleet-serve is away and he is at the desk: when he leaves that one rings', [[], ['1 needs-you: api-4']], [at, await rang()]);
  await later(60); is('...once', [], await none());
  desk(true); await later(6); for (const k of [5, 6]) rec(A, 'acme-api', `api-${k}`, 'need-you'); rec(A, 'acme-api', 'api-10', 'ready'); rec(B, 'toolbox', 'w-2', 'need-you'); learned(A, 'swift-wren', SECRET); learned(B, 'amber-otter', SECRET); const held = await none();
  await restart(A, () => rec(A, 'acme-api', 'api-6', 'working')); await sleep(2500); desk(false); await later(6);
  //   A push names four of them. The fifth, what the other machine's ghost learned, is in the number.
  is('what the desk held before the restart rings when he leaves, an answer and what a ghost learned too, and what he answered there meanwhile does not', { 'at the desk': [], 'when he leaves': ['5 mixed: api-10 api-5 swift-wren w-2'] }, { 'at the desk': held, 'when he leaves': await rang() });

  // ── what the last look had not seen ───────────────────────────────────────
  await later(120);
  await restart(A, () => { rec(A, 'acme-api', 'new-1', 'need-you'); rec(A, 'acme-api', 'stale', 'need-you', { ts: now() - 100 * DAY }); rec(A, 'acme-api', 'api-1', 'need-you'); rec(B, 'toolbox', 'new-2', 'need-you'); rec(B, 'toolbox', 'w-1', 'need-you'); });
  is('a session that was not there, and one that was answered and waits for another thing, ring from both machines in one push; one whose record is old does not', ['4 needs-you: api-1 new-1 new-2 w-1'], await rang());
  await restart(A, () => { rec(A, 'acme-web', 'master', 'idle'); led(A, 'acme-web', 1); rec(B, 'toolbox', 'master', 'idle'); led(B, 'toolbox', 1); });
  is('the first items of two leads that were not there', ['2 waiting: master master'], await rang());
  await restart(A, () => { led(A, 'acme-api', 2, 3600); led(B, 'toolbox', 2, 3600); });
  is('...and one more of a lead that was, whatever its date', ['2 waiting: master master'], await rang());
  pane('cf-acme-api', 'api-5', DIALOG); pane('cf-acme-api', 'dlg-2', DIALOG); await Promise.all(['api-5', 'dlg-2'].map(n => drawn('cf-acme-api', n))); await later(21);
  const stands = await rang(1, 2500); await restart(A, () => rec(A, 'acme-api', 'dlg-2', 'need-you'));
  is('a permission dialog that came up meanwhile rings as one, and the one that stood there does not again', [['1 permission: api-5'], ['2 mixed: dlg-2 dlg-2']], [stands, await rang()]);
  //   This one runs on, and asks every three seconds: that the other gave no answer is all that makes it a gap.
  await later(20); await restart(B, async () => { for (const n of ['new-3', 'w-1']) rec(B, 'toolbox', n, 'need-you'); await sleep(5000); });
  is('a session that began on the paired machine while that one was away, and one there that was answered and waits for another thing', ['2 needs-you: new-3 w-1'], await rang(1, 1500, 16000));

  // ── a short gap and a long one ────────────────────────────────────────────
  await restart(A, () => { rec(A, 'acme-api', 'api-7', 'ready'); rec(B, 'toolbox', 'w-7', 'ready'); fs.appendFileSync(lost, 'x\n'); fs.appendFileSync(notice, `${JSON.stringify({ event: 'switched', profile: 'work', from: 'a', to: 'b' })}\n`); });
  is('two answers given during a short gap, a wake that never landed and an account that was switched ring', ['4 mixed: api-7 master w-7'], await rang());
  desk(true); await later(6); rec(A, 'acme-api', 'api-9', 'ready'); await sleep(2500);
  await restart(A, async () => { rec(A, 'acme-api', 'api-8', 'ready'); rec(B, 'toolbox', 'w-8', 'ready'); for (let k = 0; k < 5; k++) { rec(A, 'acme-api', `night-${k}`, 'need-you'); rec(B, 'toolbox', `night-${k}`, 'need-you'); } await later(8 * 3600); learned(A, 'swift-wren', SECRET); learned(B, 'amber-otter', SECRET); desk(false); });
  is('after a night away, ten sessions that wait since are one push, and no answer is in it, given then or held at the desk before, nor what a ghost learned', ['10'], (await rang()).map(s => s.split(' ')[0]));
  is('...and that is all', [], await none());
  A.kid.kill('SIGSTOP'); rec(B, 'toolbox', 'dawn', 'need-you'); rec(B, 'toolbox', 'w-9', 'ready'); await later(3600); await sleep(1200); A.kid.kill('SIGCONT');
  is('a laptop that slept rings for the session that began on the other machine meanwhile, and for no answer', ['1 needs-you: dawn'], await rang(1, 3500));

  } else {
  // ── nothing drops what a gap found ────────────────────────────────────────
  await later(120); tune({ quiet_after_poll: 30 }); let poll = true;
  const polling = (async () => { while (poll) { try { await tablet.api(A.base, 'GET', '/api/projects'); } catch {} await sleep(150); } })();
  await sleep(1500); rec(A, 'acme-api', 'api-7', 'working'); await sleep(1500); rec(A, 'acme-api', 'api-7', 'need-you'); const looking = await none(2500);
  await restart(A, () => rec(A, 'acme-api', 'api-8', 'need-you')); const found = await rang();
  poll = false; await polling;
  is('an app that asks all the while is quiet for what happens in front of it, and not for what began while nobody looked', [[], ['1 needs-you: api-8']], [looking, found]);
  tune({ quiet_after_poll: 0, debounce: 30 }); await B.stop(); rec(B, 'toolbox', 'w-3', 'need-you');
  await restart(A, () => rec(A, 'acme-api', 'api-9', 'need-you')); const first = await rang(); await B.start(); const within = await none(14000); await later(31);
  is('the burst\'s window delays what the other machine is found to have had, and does not swallow it', [['1 needs-you: api-9'], [], ['1 needs-you: w-3']], [first, within, await rang()]);
  tune({ debounce: 0 }); await none(1000); gate.shut = true; gate.tries = 0;
  await restart(A, () => rec(A, 'acme-api', 'net-1', 'need-you')); const off = await none(), tries = gate.tries; gate.shut = false; await later(31);
  is('no network yet when it starts: it is tried again, and not at every look', [[], 1, ['1 needs-you: net-1']], [off, tries, await rang()]);
  is('...until it arrived', [], (await later(31), await none(2500)));

  // ── the file comes after the push ─────────────────────────────────────────
  gate.hold = true; rec(A, 'acme-api', 'mid-1', 'working'); await sleep(2500); rec(A, 'acme-api', 'mid-1', 'need-you'); await until(() => gate.held);
  await new Promise((r) => { A.kid.once('exit', r); A.kid.kill('SIGKILL'); }); gate.hold = false; await A.start();
  is('killed while a push is on its way: it rings after the restart', ['1 needs-you: mid-1'], await rang());

  // ── an app, and a phone that is subscribed on both ────────────────────────
  await phone.assert(A.base); await setApple(A); await setApple(B, 'com.example.vm');
  is('control: an app is subscribed', 201, (await phone.api(A.base, 'POST', '/api/push/subscribe', { kind: 'apns', token: APP, workers: true })).status);
  await none(2500); hold(A, 'calm-finch'); await until(() => apple.pushes.some(p => JSON.parse(p.body).aps.category === 'n1')); await sleep(1500); apple.pushes.length = 0; seen = desktop.got().length;
  tune({ quiet_after_poll: 30 }); poll = true; const app = (async () => { while (poll) { try { await phone.api(A.base, 'GET', '/api/projects'); } catch {} await sleep(150); } })();
  await restart(A, async () => { hold(A, 'steady-heron'); await later(700); });
  await until(() => apple.pushes.length >= 1); await sleep(2000); poll = false; await app; tune({ quiet_after_poll: 0 });
  is('a ghost stopped at an act during a long gap has its alert on the app, which asks all the while, and the one before it no second one', ['n1'], apple.pushes.map(p => JSON.parse(p.body).aps.category));
  seen = desktop.got().length; apple.pushes.length = 0;
  const phoneB = await client(B, 'phone'); await phoneB.api(B.base, 'POST', '/api/push/subscribe', { kind: 'apns', token: APP, workers: true }); await sleep(3000); apple.pushes.length = 0;
  await A.stop(); rec(B, 'toolbox', 'w-4', 'need-you'); await until(() => apple.pushes.length); await A.start(); await sleep(5000);
  is('a phone on both machines that the other one rang meanwhile is not rung again', ['com.example.vm'], apple.pushes.map(p => p.headers['apns-topic']));

  // ── what the file is, and a file that is not one ──────────────────────────
  const text = read(FILE);
  is('it is for this account alone', '600', (fs.statSync(FILE).mode & 0o777).toString(8));
  is('it has names and status words in it, and neither what anybody wrote nor a device', [true, []], [text.includes('api-9'), [SECRET, 'invoice', APP, sub.keys.auth, 'http://'].filter(s => text.includes(s))]);
  { const at = () => fs.statSync(FILE).mtimeMs; await until(() => Date.now() - at() > 2500, 15000); const a = at(); await sleep(2500); const b = at(); await later(61); await sleep(1500);
    is('it is written when something changes, and once a minute', [true, true], [a === b, at() > b]); }
  const line = () => read(A.log).split('\n').filter(l => l.includes('serve-push-state.json cannot be used')).map(l => l.split('look: ')[1]);
  await none(1000);
  for (const [name, spoil, why] of [
    ['torn', () => fs.writeFileSync(FILE, text.slice(0, text.length / 2)), 'it is not whole'],
    ['from a newer version', () => fs.writeFileSync(FILE, JSON.stringify({ ...JSON.parse(text), v: 2 })), 'it is from another version (2)'],
    ['not one of these', () => fs.writeFileSync(FILE, JSON.stringify({ v: 1, maps: { sessions: 'x' } })), 'part of it is not what this version writes'],
  ]) {
    const was = line().length; let k = 0;
    await restart(A, () => { spoil(); rec(A, 'acme-api', `after-${++k}`, 'need-you'); }); const quiet = (await none()).filter(s => /api-|after-|waiting/.test(s.replace(/api-3 \(acme-mcp\)/, '')));
    is(`a file that is ${name} is a first look, said once, and written anew`, [[], [why], 1], [quiet, line().slice(was), JSON.parse(read(FILE)).v]);
  }
  await restart(A, () => { fs.rmSync(FILE); fs.mkdirSync(FILE); }); await none(); await tablet.assert(A.base);
  is('one that can be neither read nor written stops nothing, and each is said once', [200, 1, 1], [(await tablet.api(A.base, 'GET', '/api/push/key')).status, line().filter(l => /EISDIR/.test(l)).length, read(A.log).split('\n').filter(l => l.includes('could not write down what it knows')).length]);
  await restart(A, () => fs.rmdirSync(FILE)); await until(() => fs.existsSync(FILE)); await none(1500);

  // ── nobody can be told, and nobody is there to tell ───────────────────────
  await tablet.assert(A.base); await phone.assert(A.base);
  await tablet.api(A.base, 'POST', '/api/push/unsubscribe', { endpoint: site.endpoint }); await sleep(1500); await A.cli('push', 'apns', 'off'); await sleep(1500); rec(A, 'acme-api', 'keyless', 'need-you'); await sleep(1500); apple.pushes.length = 0; await setApple(A); await until(() => apple.pushes.length); await sleep(1500);
  is('what begins to wait while the key for Apple is out rings when it is back', 1, apple.pushes.length);
  await phone.api(A.base, 'POST', '/api/push/unsubscribe', { kind: 'apns', token: APP });
  const gone = await until(() => !fs.existsSync(FILE)); rec(A, 'acme-api', 'later-1', 'need-you'); await sleep(1500); seen = desktop.got().length;
  await restart(A); await tablet.api(A.base, 'POST', '/api/push/subscribe', site);
  is('with no device left nothing is kept, and the next one starts from what is there', [true, []], [gone, (await none()).filter(s => /later-1/.test(s))]);

  }
  is(`what is asked is in neither log (${HALF})`, [], [A.log, B.log].filter(f => !read(f) || read(f).includes('invoice')).map(f => path.basename(path.dirname(f))));
  is(`no connection was made off this machine (${HALF})`, [], [...new Set(read(path.join(T, 'net.log')).split('\n').filter(l => l && !/^(localhost|127\.0\.0\.1|::1) /.test(l)))]);
} finally { for (const s of ['cf-acme-api', 'cf-toolbox']) tmux('-L', s, 'kill-server'); await finish(); }
process.exit(0);
}
