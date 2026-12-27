#!/usr/bin/env node
// test/helpers/paired-push-live-check.mjs — a phone subscribed on one machine rings for the sessions of the
// one paired with it (docs/mobile.md §9, lib/paired-push.mjs), through two real fleet-serves:
//
//     node test/helpers/paired-push-live-check.mjs [root]     one "name <US> want <US> got" row each
//
// "laptop" has the subscriptions and "vm" the sessions, until the phone subscribes on both. The two send to
// Apple under different bundle ids here, only so that a row can say WHICH of them rang.
//   Two halves, each with a pair of servers of its own, run side by side: most of this is waiting.
import './isolated.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HALF = process.env.PAIRED_PUSH_HALF;
if (!HALF) {
  const half = (n) => new Promise((resolve) => {
    let out = '';
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env: { ...process.env, PAIRED_PUSH_HALF: n }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.setEncoding('utf8').on('data', d => { out += d; }); p.on('close', code => resolve({ out, code }));
  });
  const done = await Promise.all([half('one'), half('both')]);
  process.stdout.write(done.map(d => d.out).join(''));
  process.exitCode = done.some(d => d.code !== 0) ? 1 : 0;
} else {
const { FROM, T, apple, is, sleep, until, read, put, now, later, learned, desk, host, client, pair, browser, setApple, finish } = await import('./paired-serves.mjs');

const SECRET = 'pay the acme-web invoice', APP = 'a1'.repeat(32), LAPTOP = 'com.example.app', VM = 'com.example.vm';
const rec = (h, project, slot, status, more = {}) => put(path.join(h.fleet, `${project}-${slot}.json`), JSON.stringify({ session_id: `${project}-${slot}`, sock: `cf-${project}`, slot, cwd: '/x', status, ts: now(), ...more }));
const led = (h, project, n) => put(path.join(h.fleet, `${project}-master.ledger`), JSON.stringify({ v: 1, seq: 9, items: Array.from({ length: n }, (_, k) => ({ id: String(k + 1), text: `${SECRET} ${k}`, at: Date.now() - 7200e3, state: 'open', source: 'question', turnId: 't1', plain: { text: SECRET, at: Date.now(), by: 'judge' } })) }));
const tmux = (...a) => spawnSync('tmux', ['-u', ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '', TMUX_TMPDIR: T } });
const digest = /^[A-Za-z0-9_-]{16}$/;
let holds = 0;
const hold = (h, slug) => { const id = (++holds).toString(16).padStart(12, 'a'); h.ghost(slug, m => m.holds.push({ id, at: now(), fp: id, tool: 'Bash', acts: [{ kind: 'shell', label: SECRET }] })); return id; };

try {
  desk(false);
  const A = await host('laptop', ['acme-api']), B = await host('vm', ['toolbox', 'billing-svc']);
  // The vm's tmux: slow at the capture of a dialog (paneCapture's, by its -e) while SLOW is there, and it
  // notes each one. The sign-ins' own look has another capture, and is left alone.
  const SLOW = path.join(T, 'slow'), READS = path.join(T, 'reads'), real = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
  put(path.join(T, 'shim', 'tmux'), `#!/bin/sh\ncase " $* " in *" capture-pane -p -e "*) echo r >> '${READS}'; [ -e '${SLOW}' ] && sleep 6;; esac\nexec '${real}' "$@"\n`);
  fs.chmodSync(path.join(T, 'shim', 'tmux'), 0o755); B.env.PATH = `${path.join(T, 'shim')}:${B.env.PATH}`;
  for (const h of [A, B]) h.ghost(h === A ? 'swift-wren' : 'amber-otter');
  await Promise.all([A.start(), B.start()]);
  const phone = await client(A, 'phone'), tablet = await client(A, 'tablet'), watch = await pair(A, B);

  put(path.join(B.fleet, 'cf-billing-svc.pair'), 'hide\n');
  if (HALF === 'one') {
  // ── what crosses, and what a machine keeps ────────────────────────────────
  is('a machine with nothing running says nothing', [false, false], [(await watch())].flatMap(w => ['push' in w, 'rings' in w]));
  rec(B, 'toolbox', 'master', 'ready'); led(B, 'toolbox', 1); rec(B, 'toolbox', 'old-one', 'need-you'); rec(B, 'billing-svc', 'master', 'need-you'); led(B, 'billing-svc', 3); rec(B, 'billing-svc', 'tax-run', 'need-you');
  const w1 = await watch();
  is('a session crosses as its project, its name and a word, and a lead with a digest for each item',
     [[['cf-toolbox', 'master', 'ready', 'toolbox'], ['cf-toolbox', 'old-one', 'need-you', 'toolbox']], [['ago', 'items', 'project', 'sock'], 1, true]],
     [w1.push?.sessions.map(r => ['sock', 'slot', 'status', 'project'].map(k => r[k])).sort((a, b) => (a[1] < b[1] ? -1 : 1)), w1.push?.leads.flatMap(l => [Object.keys(l).sort(), l.items.length, digest.test(l.items[0])])]);
  is('a private project sends neither its name nor a count', [false, 2, 1], [/billing|tax-run/.test(JSON.stringify(w1)), w1.push?.sessions.length, w1.push?.leads.length]);
  is('...nor does anything of what is asked cross', false, JSON.stringify(w1).includes('invoice'));
  is('it is for the other machine\'s push watch and for nobody else that asks', [false, false], [(await watch('phone'))].flatMap(w => ['push' in w, 'rings' in w]));
  put(path.join(B.fleet, 'cf-toolbox.pair'), 'hide\n'); const w2 = await watch(); fs.rmSync(path.join(B.fleet, 'cf-toolbox.pair'));
  is('a machine that keeps all of them reads like one with nothing running', [true, false], [w2.ok, 'push' in w2]);

  }

  // ── the phone and a desk's browser, subscribed on the laptop alone ────────
  const S = ['api-2', 'docs', 'late', 'held', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9'];
  for (const s of HALF === 'one' ? S : [...S, 'master']) rec(B, 'toolbox', s, 'working');
  for (const h of [A, B]) { await setApple(h, h === A ? LAPTOP : VM); await h.cli('push', 'apns', '--details', 'on'); }
  const desktop = await browser('desktop');
  const subscribe = async (who, h, body, from = '') => { if (from) put(FROM, from); const r = await who.api(h.base, 'POST', '/api/push/subscribe', body); fs.rmSync(FROM, { force: true }); return r.status; };
  const app = (workers) => ({ kind: 'apns', token: APP, workers }), PHONE = '100.64.0.9';
  is('control: the app and a browser are subscribed', [201, 201], [await subscribe(phone, A, app(true), PHONE), await subscribe(tablet, A, { ...desktop.sub(), workers: true })]);
  let seen = 0;
  // What rang since the last look, once `n` alerts are there and it has been quiet: [who, title, body].
  const rang = async (n = 1, settle = 1200, ms = 7000) => {
    await until(() => apple.pushes.filter(p => p.answered === 200).length >= n, ms); await sleep(settle);
    const got = apple.pushes.filter(p => p.answered === 200).map(p => { const b = JSON.parse(p.body); return { by: p.headers['apns-topic'] === VM ? 'vm' : 'laptop', title: b.aps.alert.title, body: b.aps.alert.body, id: b.id, category: b.aps.category }; });
    const web = desktop.got().slice(seen); seen += web.length; apple.pushes.length = 0;
    return { app: got, web };
  };
  const both = ({ app, web }) => [app.map(a => `${a.by}: ${a.title}, ${a.body}`), web.map(p => `${p.kind}: ${p.sessions?.map(s => `${s.session}, ${s.project}`)}`)];
  const first = both(await rang(0, 2500));
  if (HALF === 'one') {
  is('what already waited there at the first look is not news', [[], []], first);

  // ── each kind of event, once, on both ─────────────────────────────────────
  rec(B, 'toolbox', 'api-2', 'need-you'); const r1 = await rang();
  is('a session there that needs him rings here, and says which machine', [['laptop: api-2 needs you, toolbox on vm'], ['needs-you: api-2, toolbox on vm']], both(r1));
  is('...and a tap opens it there', { open: 'session', project: 'toolbox@vm', session: 'api-2' }, (({ ok, ...j }) => j)((await phone.api(A.base, 'GET', `/api/push/open?id=${r1.app[0]?.id}`)).json));
  rec(B, 'toolbox', 'docs', 'ready');
  is('an answer', [['laptop: docs has an answer, toolbox on vm'], ['answer: docs, toolbox on vm']], both(await rang()));
  rec(B, 'toolbox', 'master', 'working'); await sleep(1500); rec(B, 'toolbox', 'master', 'need-you');
  is('a lead', [['laptop: master needs you, toolbox on vm'], ['needs-you: master, toolbox on vm']], both(await rang()));
  led(B, 'toolbox', 3); const r2 = await rang();
  is('a lead\'s new items, two of them once', [1, ['waiting']], [r2.app.length, r2.web.map(p => p.kind)]);
  hold(B, 'amber-otter'); const r3 = await rang();
  is('a ghost\'s held act: the app has its alert with the buttons, the browser a need-you', [['n1'], ['needs-you: amber-otter, ghosts on vm']], [r3.app.map(a => a.category), both(r3)[1]]);
  learned(B, 'amber-otter', SECRET); const w4 = await watch(), r7 = await rang();
  is('what a ghost there learned rings here in the morning, once', [['laptop: amber-otter has an answer, ghosts on vm'], ['answer: amber-otter, ghosts on vm']], both(r7));
  is('...and crosses as which ghost, never what', [['id', 'project', 'slot', 'sock'], false], [Object.keys(w4.push?.told?.[0] || {}).sort(), JSON.stringify(w4).includes('invoice')]);
  rec(B, 'billing-svc', 'tax-run', 'working'); await sleep(1500); rec(B, 'billing-svc', 'tax-run', 'need-you');
  is('a session of a private project rings nowhere', [[], []], both(await rang(0, 2500)));

  // ── a permission dialog, drawn by a real pane ─────────────────────────────
  const dialog = fileURLToPath(new URL('../fixtures/claude-permission-bash.txt', import.meta.url));
  tmux('-L', 'cf-toolbox', '-f', '/dev/null', 'new-session', '-d', '-s', 'old-one', '-x', '110', '-y', '50', `cat '${dialog}'; sleep 600`);
  await until(() => /Do you want/.test(tmux('-L', 'cf-toolbox', 'capture-pane', '-p', '-t', 'old-one').stdout)); rec(B, 'toolbox', 'old-one', 'need-you');
  const w3 = await until(async () => { const w = await watch(); return w.push?.asks.length ? w : null; }), r4 = await rang();
  is('a dialog that comes up in a session that already waited rings as a need-you, and not as one to approve here', [['laptop: old-one needs you, toolbox on vm'], ['needs-you: old-one, toolbox on vm']], both(r4));
  is('...and crosses as the fact, with no command and no tool', [['id', 'lead', 'project', 'slot', 'sock'], true], [Object.keys(w3?.push.asks[0] || {}).sort(), digest.test(w3?.push.asks[0]?.id)]);
  is('...once, however long it stands there', [[], []], both(await rang(0, 2500)));

  // ── what could not be read is not nothing ─────────────────────────────────
  const reads = () => read(READS).split('\n').length, n0 = reads(); await sleep(4000);
  is('a dialog that stands is not read again for every answer', true, reads() - n0 <= 1);
  put(SLOW, 'x'); rec(B, 'toolbox', 'w1', 'need-you'); const t0 = Date.now(), slow = await watch(), took = Date.now() - t0;
  is('panes that are slow to read cost the answer nothing but the dialogs', [true, ['asks'], true, true], [Array.isArray(slow.items), slow.unread, slow.push?.sessions.length > 5, took < 4000]);
  const r5 = both(await rang(1, 2000)); fs.rmSync(SLOW); const r6 = both(await rang(0, 9000));
  is('...the session still rings, and the dialog that stood there does not ring again, then or after', [[['laptop: w1 needs you, toolbox on vm'], ['needs-you: w1, toolbox on vm']], [[], []]], [r5, r6]);
  fs.mkdirSync(path.join(B.fleet, 'torn.json')); const torn = await watch();
  for (const p of ['toolbox', 'ghosts']) put(path.join(B.fleet, `cf-${p}.pair`), 'hide\n'); const priv = await watch(); for (const p of ['toolbox', 'ghosts']) fs.rmSync(path.join(B.fleet, `cf-${p}.pair`));
  const says = (w) => ['push', 'ghosts', 'unread'].map(k => w[k] ?? null);
  is('a machine that cannot read its sessions says so, and the same with all of them private', [[null, null, ['push', 'ghosts']], [null, null, ['push', 'ghosts']]], [says(torn), says(priv)]);
  await sleep(2500); fs.rmdirSync(path.join(B.fleet, 'torn.json')); is('...and what waited there all along is not news after it', [[], []], both(await rang(0, 2500)));
  // The whole folder: every session is out of its sight, and one of them comes to need him meanwhile.
  fs.renameSync(B.fleet, `${B.fleet}.away`); fs.writeFileSync(B.fleet, ''); const blind = await watch(); await sleep(2500);
  fs.rmSync(B.fleet); const back = `${B.fleet}.away`; put(path.join(back, 'toolbox-w2.json'), JSON.stringify({ session_id: 'toolbox-w2', sock: 'cf-toolbox', slot: 'w2', cwd: '/x', status: 'need-you', ts: now() })); fs.renameSync(back, B.fleet);
  is('...and still answers the rest when its whole folder is out of its sight', [true, ['push', 'ghosts']], [Array.isArray(blind.items), blind.unread]);
  is('what came to need him meanwhile rings when it can read again, and nothing that stood there does', [['laptop: w2 needs you, toolbox on vm'], ['needs-you: w2, toolbox on vm']], both(await rang(1, 2500)));

  // ── read on its own machine only ──────────────────────────────────────────
  const local = (h, project) => { h.ghost(h === A ? 'swift-wren' : 'amber-otter', m => { m.crashed = { at: now(), n: 3, tail: [] }; m.signin = { at: now(), why: 'x' }; }); fs.appendFileSync(path.join(h.fleet, `cf-${project}.needyou.undelivered`), 'x\n'); };
  for (const [h, p] of [[A, 'acme-api'], [B, 'toolbox']]) put(path.join(h.fleet, `cf-${p}.needyou.undelivered`), 'x\n');
  rec(A, 'acme-api', 'master', 'ready'); await sleep(2500); await rang(0, 0);
  local(B, 'toolbox'); const there = await rang(0, 3000); local(A, 'acme-api'); const here = await rang(1);
  is('a crashed ghost, one without its sign-in and a wake that never landed ring for their own machine only', [0, 0, 3], [there.app.length, there.web.length, here.web[0]?.n]);

  // ── at the desk, and a machine that goes away ─────────────────────────────
  desk(true); await later(6); rec(B, 'toolbox', 'held', 'need-you'); await sleep(2500); const at = both(await rang(0, 0)); rec(B, 'toolbox', 'held', 'working'); await sleep(1500); desk(false); await later(6);
  is('at the desk it is held, and dropped when it is answered there', [[[], []], [[], []]], [at, both(await rang(0, 2500))]);
  desk(true); await later(6); rec(B, 'toolbox', 'held', 'need-you'); await sleep(2500); const quiet = both(await rang(0, 0)); desk(false); await later(6);
  is('...and rings when he leaves, if it still waits there', [[[], []], [['laptop: held needs you, toolbox on vm'], ['needs-you: held, toolbox on vm']]], [quiet, both(await rang(1, 1500))]);
  await B.stop(); await sleep(2500); await B.start(); rec(B, 'toolbox', 'late', 'need-you');
  is('a machine that was away rings for what is new and for nothing that stood there', [['laptop: late needs you, toolbox on vm'], ['needs-you: late, toolbox on vm']], both(await rang(1, 2500, 12000)));

  fs.mkdirSync(path.join(B.fleet, 'torn.json')); await sleep(2500); await later(301); rec(B, 'toolbox', 'w3', 'need-you');
  is('a file that nobody can ever read keeps a machine silent for five minutes and no longer', ['laptop: w3 needs you, toolbox on vm'], both(await rang(1, 2000))[0]);
  } else {
  // ── the phone subscribed on both ──────────────────────────────────────────
  const phoneB = await client(B, 'phone'), tabletB = await client(B, 'tablet');
  const turn = async (s, n = 1, settle = 2000) => { rec(B, 'toolbox', s, 'need-you'); return (await rang(n, settle, 9000)).app.map(a => a.by).sort(); };
  await subscribe(phoneB, B, app(true), PHONE); await rang(1, 2000);          // its own ghost's requests, which stood there
  is('subscribed on both, the machine it happened on rings, and the other does not', ['vm'], await turn('w1'));
  learned(B, 'amber-otter', SECRET);
  is('...and so with what a ghost there learned: that machine tells it, and the other does not', ['vm'], (await rang(0, 3000)).app.map(a => a.by));
  await subscribe(phoneB, B, app(false), PHONE); await sleep(1500);
  is('workers off there and on here: this one rings, for that one would not', ['laptop'], await turn('w2'));
  await subscribe(phone, A, app(false), PHONE); await subscribe(phoneB, B, app(true), PHONE); await sleep(1500);
  is('workers off here and on there: that one rings', ['vm'], await turn('w3'));
  await subscribe(phone, A, app(true), PHONE); await sleep(1500);
  apple.answer = (p) => (p.headers['apns-topic'] === VM ? { status: 500, reason: 'InternalServerError' } : { status: 200 });
  is('its send fails: this one sends it after all', ['laptop'], await turn('w4', 1, 3000));
  is('...and the next one at once, for that machine names the phone no more', ['laptop'], await turn('w5'));
  apple.answer = () => ({ status: 200 });
  await later(1000);
  is('a send there that arrives puts the phone in its hands again', [true, ['vm']], [(await turn('w6', 1, 2500)).includes('vm'), await turn('w7')]);   // its send may land before the laptop's next look
  await B.stop();
  is('it stops answering: what it rang for does not ring again here', [], (await rang(0, 3000)).app);
  await later(130);
  is('...until two minutes are over and it is still silent, for it may never have sent it', ['laptop'], (await rang(1)).app.map(a => a.by));
  await B.start(); await B.cli('push', 'apns', 'off'); await phone.assert(A.base); await subscribe(phone, A, app(false), PHONE); await sleep(2500);
  // The lead comes to need him in the same moment, so there is a push to look at and not only a silence.
  for (const s of ['w9', 'master']) rec(B, 'toolbox', s, 'need-you');
  is('workers off here is off for that machine\'s too: of a worker and a lead, the lead', ['laptop: master needs you, toolbox on vm'], both(await rang(1, 4000, 12000))[0]);
  await subscribe(phone, A, app(true), PHONE); await sleep(1500);
  is('a machine without the key to send names no app, so one key on one machine is enough', ['laptop'], await turn('w8'));

  // ── two browsers of one phone ─────────────────────────────────────────────
  // Their sign-ins ran out while this check moved the clock.
  await tablet.assert(A.base); await tabletB.assert(B.base);
  const siteB = await browser('site-b'), again = await subscribe(tabletB, B, { ...siteB.sub(), workers: true });
  const webs = async (s) => { const a = desktop.got().length, b = siteB.got().length; rec(B, 'toolbox', s, 'need-you'); await until(() => siteB.got().length > b); await sleep(1500); return [desktop.got().length - a, siteB.got().length - b]; };
  for (const s of ['x1', 'x2', 'x3']) rec(B, 'toolbox', s, 'working'); await sleep(2500);
  is('two browsers nothing ties together are both told', [1, 1], await webs('x1'));
  is('control: both subscribe, and again from one address', [201, 201, 201], [again, await subscribe(tablet, A, { ...desktop.sub(), workers: true }, '100.64.0.1'), await subscribe(tabletB, B, { ...siteB.sub(), workers: true }, '100.64.0.1')]); await sleep(1500);
  is('...and from one tailnet address they are one, told by the machine it happened on', [0, 1], await webs('x2'));
  // The first one goes: while it is there, that machine does tell this device.
  await tabletB.api(B.base, 'POST', '/api/push/unsubscribe', { endpoint: siteB.sub().endpoint });
  const refused = await browser('refused', 500); await subscribe(tabletB, B, { ...refused.sub(), workers: true }, '100.64.0.1'); await sleep(1500);
  const n = desktop.got().length; rec(B, 'toolbox', 'x3', 'need-you'); await until(() => desktop.got().length > n, 9000); await sleep(1500);
  is('...and one that its push service refuses there is told from here after all', [true, 1], [refused.got().length > 0, desktop.got().length - n]);
  }
  is(`what is asked is in neither log (${HALF})`, [], [A.log, B.log].filter(f => !read(f) || read(f).includes('invoice')).map(f => path.basename(path.dirname(f))));
  is(`no connection was made off this machine (${HALF})`, [], [...new Set(read(path.join(T, 'net.log')).split('\n').filter(l => l && !/^(localhost|127\.0\.0\.1|::1) /.test(l)))]);
} finally { tmux('-L', 'cf-toolbox', 'kill-server'); await finish(); }
process.exit(0);
}
