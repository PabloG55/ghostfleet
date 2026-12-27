#!/usr/bin/env node
// test/helpers/ghost-alerts-live-check.mjs — a ghost's held act or question as an alert of its own on a
// native app (docs/mobile.md §9), through two real paired fleet-serves on throwaway HOMEs. The app is
// subscribed on one ("laptop"); ghosts run on both. The rules themselves are apns-check.mjs's rows:
//
//     node test/helpers/ghost-alerts-live-check.mjs [root]     one "name <US> want <US> got" row each
//
// The ghosts are folders written here, so nothing starts a session, and the phone's push service and
// Apple are both stand-ins. NET_SKEW (net-record.cjs) moves both daemons' clocks together.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { startApns, makeKey } from './apns-stand-in.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await sleep(50); } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.t`, text); fs.renameSync(`${f}.t`, f); };

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-galerts-')));
reapTmux(T);
const apple = await startApns({ dir: path.join(T, 'tls') });
const keyFile = path.join(T, 'AuthKey_ABC123DEFG.p8'); makeKey(keyFile);
const SKEW = path.join(T, 'skew'), FROM = path.join(T, 'from'), WEB = path.join(T, 'web.jsonl'), WSUB = path.join(T, 'web-sub.json'), DESK = path.join(T, 'desk.json');
const desk = (here) => put(DESK, JSON.stringify({ idle: here ? 1 : 90000, locked: false }));
let skew = 0;
const now = () => Math.floor(Date.now() / 1000) + skew;
const later = async (s) => { skew += s; put(SKEW, String(skew)); await sleep(300); };
const SERVE = path.join(ROOT, 'bin', 'fleet-serve.mjs');
const kids = [];
const port = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };

async function host(id) {
  const dir = path.join(T, id), HOME = path.join(dir, 'home'), gh = path.join(dir, 'ghosts'), fleet = path.join(HOME, '.claude', 'fleet');
  const h = { id, gh, fleet, config: path.join(dir, 'serve.json'), log: path.join(dir, 'serve.log'), port: await port() };
  h.base = `http://localhost:${h.port}`;
  for (const d of [fleet, gh]) fs.mkdirSync(d, { recursive: true });
  put(path.join(gh, '.ghostfleet-ghosts'), 'ghosts\n');
  put(path.join(HOME, '.config', 'ghostfleet', 'projects'), `ghosts\t${gh}\twork\n`);
  put(path.join(HOME, '.config', 'ghostfleet', 'local-trust'), 'off\n');
  put(h.config, JSON.stringify({ bind: '127.0.0.1', port: h.port, rp_id: 'localhost', origins: [h.base], clients: [],
    rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 }, push: { scan: 1, debounce: 0, quiet_after_poll: 0, at_mac_idle: 120 } }));
  h.env = { ...process.env };
  for (const k of Object.keys(h.env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete h.env[k];
  delete h.env.CLAUDE_CONFIG_DIR;
  Object.assign(h.env, { HOME, TMUX: '', TMUX_TMPDIR: T, CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_GHOSTS_HOME: gh, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off',
    GHOSTFLEET_SERVE_CONFIG: h.config, GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl'), GHOSTFLEET_PUSH_ALLOW_HTTP: '1', GF_TEST_RUN: process.env.GF_TEST_RUN || T,
    GHOSTFLEET_APNS_ADDR: apple.url, NODE_EXTRA_CA_CERTS: apple.ca, NODE_OPTIONS: `--require=${path.join(HERE, 'net-record.cjs')}`, NET_RECORD: path.join(T, 'net.log'), NET_SKEW: SKEW, NET_FROM: FROM, GHOSTFLEET_AT_MAC_FILE: DESK });
  h.cli = (...args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [SERVE, ...args], { env: h.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; for (const o of [p.stdout, p.stderr]) o.setEncoding('utf8').on('data', d => { text += d; });
    p.on('close', (code) => resolve({ code, text }));
  });
  h.start = async () => {
    const f = fs.openSync(h.log, 'a');
    h.kid = spawn(process.execPath, [SERVE], { env: h.env, stdio: ['ignore', f, f], cwd: T }); fs.closeSync(f); kids.push(h.kid);
    if (!await until(async () => (await request(h.base, 'GET', '/healthz')).status === 200, 20000)) throw new Error(`${id} never answered: ${read(h.log).slice(-400)}`);
  };
  h.stop = () => new Promise((r) => { h.kid.once('exit', r); h.kid.kill(); });
  // A ghost is its folder. `f(meta)` changes what it waits on its owner for.
  h.ghost = (slug, f = () => {}) => {
    const file = path.join(gh, slug, '.ghost.json');
    const m = JSON.parse(read(file) || JSON.stringify({ name: slug, slug, created: now(), run: { want: false, at: now(), by: 'owner' }, holds: [], asks: [] }));
    f(m); put(file, JSON.stringify(m));
  };
  return h;
}
const code = (s) => (s.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
const SECRET = 'pay the acme-web invoice';
let seq = 0;
const hold = (h, slug, at = now()) => { const id = (++seq).toString(16).padStart(12, 'a'); h.ghost(slug, m => m.holds.push({ id, at, fp: id, tool: 'Bash', acts: [{ kind: 'shell', label: SECRET }] })); return id; };
const ask = (h, slug, at = now()) => { const id = (++seq).toString(16).padStart(12, 'b'); h.ghost(slug, m => m.asks.push({ id, q: SECRET, at })); return id; };
const close = (h, slug) => h.ghost(slug, m => { for (const x of m.holds) x.state ||= 'no'; for (const x of m.asks) x.answered ||= { kind: 'skip', at: now() }; });
const web = () => read(WEB).split('\n').filter(Boolean).map(l => JSON.parse(l).payload);

try {
  desk(false);
  const A = await host('laptop'), B = await host('vm');
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) A.ghost(g);
  B.ghost('amber-otter');
  const old = ask(A, 'steady-heron', now() - 3600);
  await Promise.all([A.start(), B.start()]);
  const phone = new Authenticator({ rpId: 'localhost', origin: A.base }), tablet = new Authenticator({ rpId: 'localhost', origin: A.base });
  await phone.enroll(A.base, code((await A.cli('enroll', 'phone')).text));
  await tablet.enroll(A.base, code((await A.cli('enroll', 'tablet')).text));
  const paired = await B.cli('pair', A.base, code((await A.cli('pair', '--as', 'laptop')).text), '--as', 'vm');
  is('control: the two machines pair', [0, ''], [paired.code, paired.code ? paired.text.slice(-300) : '']);
  const P = await import(pathToFileURL(path.join(ROOT, 'lib', 'peers.mjs')).href);
  const toB = P.loadPeers(P.peersFile(A.config)).peers[0];
  const watch = async (onBehalf = 'push') => (await P.peerRequest(toB, { method: 'GET', pathq: '/api/logins', onBehalf, timeout: 15000 })).json;

  // ── what crosses the pairing ──────────────────────────────────────────────
  is('a machine whose ghosts wait for nothing says nothing of them', false, 'ghosts' in await watch());
  const theirs = hold(B, 'amber-otter', now() - 5);
  is('an open request crosses as an id, a name, its kind and when', [{ at: 0, id: theirs, kind: 'hold', slug: 'amber-otter' }],
     (await watch()).ghosts?.map(g => ({ ...Object.fromEntries(Object.entries(g).sort()), at: 0 })));
  is('...to the push watch of a paired machine, and to nobody else that asks', false, 'ghosts' in await watch('phone'));
  put(path.join(B.fleet, 'cf-ghosts.pair'), 'hide\n');
  const kept = await watch();
  is('a machine that keeps its ghosts to itself sends no list, no count and no empty one', [true, false, false], [kept.ok, 'ghosts' in kept, /otter|ghost/i.test(JSON.stringify(kept))]);
  fs.rmSync(path.join(B.fleet, 'cf-ghosts.pair'));
  // The mark a ghost's own hook leaves when its owner writes to it (lib/ghost-watch.mjs).
  ask(B, 'amber-otter', now() - 60); const before = (await watch()).ghosts?.map(g => g.kind);
  const W = await import(pathToFileURL(path.join(ROOT, 'lib', 'ghost-watch.mjs')).href);
  W.markOwner(path.join(B.gh, 'amber-otter'), new Date());
  is('a question he has written after is not waiting any more', [['hold', 'ask'], ['hold']], [before, (await watch()).ghosts?.map(g => g.kind)]);
  close(B, 'amber-otter');
  B.ghost('quiet-tern'); ask(B, 'quiet-tern', now() - 3600);       // and one from before the first look at the vm

  // ── the devices: an app on a phone, and a browser on a desk ───────────────
  await A.cli('push', 'apns', '--key', keyFile, '--key-id', 'ABC123DEFG', '--team-id', 'DEF123GHIJ', '--bundle-id', 'com.example.app');
  const APP = 'a1'.repeat(32);
  kids.push(spawn(process.execPath, [path.join(HERE, 'push-probe.mjs'), '--port', '0', '--status', '201', '--sub', WSUB, '--out', WEB], { stdio: 'ignore' }));
  await until(() => fs.existsSync(WSUB));
  await tablet.api(A.base, 'POST', '/api/push/subscribe', JSON.parse(read(WSUB)));
  put(FROM, '100.64.0.9');
  is('control: the app is subscribed', 201, (await phone.api(A.base, 'POST', '/api/push/subscribe', { kind: 'apns', token: APP })).status);
  fs.rmSync(FROM);
  await sleep(2500);
  is('a question from before the first look is not news', [0, 0], [apple.pushes.length, web().length]);

  const alerts = () => apple.pushes.map(p => { const b = JSON.parse(p.body); return { ...b.aps, id: b.id, collapse: p.headers['apns-collapse-id'] }; });
  const fresh = async (n, settle = 1300) => { await until(() => apple.pushes.length >= n); await sleep(settle); const a = alerts(); apple.pushes.length = 0; return a; };
  const open = async (id, who = phone) => { const r = await who.api(A.base, 'GET', `/api/push/open?id=${id}`); const { ok, text, ...j } = r.json; return [r.status, j]; };

  // ── one request, one alert ────────────────────────────────────────────────
  const h1 = hold(A, 'swift-wren'), [a1, ...none] = await fresh(1);
  is('a held act is one alert, with the buttons of its kind and a sound', [0, 'n1', 'default', 'A ghost asks before it goes on'], [none.length, a1?.category, a1?.sound, a1?.alert.title]);
  is('...with a place of its own on the lock screen', [true, true], [!!a1?.id && a1.collapse === a1.id, a1?.collapse !== 'attention']);
  is('...that names neither the ghost, nor the request, nor what is asked', [], ['swift-wren', h1, SECRET, 'ghosts'].filter(x => JSON.stringify(a1 || {}).includes(x)));
  is('a tap finds the request', [200, { open: 'hold', ghost: 'swift-wren', id: h1 }], await open(a1?.id));
  is('...for the client it was sent to and no other', 404, (await open(a1?.id, tablet))[0]);
  is('the browser is sent the held act as it always was', [['needs-you', 'swift-wren']], web().map(p => [p.kind, p.sessions?.[0]?.session]));

  const q1 = ask(A, 'calm-finch'), [a2] = await fresh(1);
  is('a question is another alert, beside the first', ['n2', 'A ghost has a question for you', true], [a2?.category, a2?.alert.title, !!a2?.collapse && a2.collapse !== a1?.collapse]);
  is('...which opens as one', [200, { open: 'ask', ghost: 'calm-finch', id: q1 }], await open(a2?.id));
  const status = (s) => put(path.join(A.fleet, 'f1.json'), JSON.stringify({ session_id: 'f1', sock: 'cf-ghosts', slot: 'calm-finch', cwd: '/x', status: s, ts: now() }));
  status('working'); await sleep(1300); status('ready');
  await until(() => web().length >= 2); await sleep(600);
  is('the turn that asked is not an answer too: the app is quiet, the browser is told as before', [0, ['needs-you', 'answer']], [apple.pushes.length, web().map(p => p.kind)]);

  const h2 = hold(B, 'amber-otter'), [a3] = await fresh(1);
  is('a ghost on the paired machine rings here, and says which machine', ['n1', 200, { open: 'hold', ghost: 'amber-otter', id: h2, host: 'vm' }], [a3?.category, ...await open(a3?.id)]);
  is('...on the app alone', 2, web().length);

  // ── past three ────────────────────────────────────────────────────────────
  hold(A, 'steady-heron'); const [g1] = await fresh(1);
  is('the fourth joins one alert for the rest: no buttons, a sound', [undefined, 'attention', 'default', 'A session needs you'], [g1?.category, g1?.collapse, g1?.sound, g1?.alert.title]);
  is('...that opens the app as it was', [200, { open: 'home' }], await open(g1?.id));
  hold(B, 'amber-otter'); const [g2, ...more] = await fresh(1);
  is('the fifth, soon after, is counted without a sound', [0, 'attention', undefined, 'passive', '2 sessions need you'], [more.length, g2?.collapse, g2?.sound, g2?.['interruption-level'], g2?.alert.title]);
  await later(620); const again = await fresh(1, 2300);
  is('...and rings once the ten minutes are up, once', [['attention', 'default', '2 sessions need you']], again.map(a => [a.collapse, a.sound, a.alert.title]));

  // ── answered ──────────────────────────────────────────────────────────────
  // A question's answer is typed to the ghost before it is kept, and there is no session here to type to.
  close(A, 'calm-finch');
  const say = (what, body) => phone.api(A.base, 'POST', `/api/ghosts/${what}`, body).then(r => r.status);
  is('a button pressed too late is refused, for either kind', [200, 409, 409],
     [await say('hold-answer', { slug: 'swift-wren', id: h1, answer: 'no' }), await say('hold-answer', { slug: 'swift-wren', id: h1, answer: 'once' }),
      await say('ask-answer', { slug: 'calm-finch', id: q1, text: 'yes' })]);
  is('the alert of an answered request still finds it', [200, { open: 'hold', ghost: 'swift-wren', id: h1 }], await open(a1?.id));
  // One of the last minutes: an older one is quiet at a first look anyway, and would show nothing here.
  apple.pushes.length = 0; hold(A, 'calm-finch'); const told = (await fresh(1)).length;
  await A.stop(); await A.start(); await sleep(2600);
  is('a fleet-serve that starts again rings for none of it twice', [1, 0], [told, apple.pushes.length]);

  // ── Apple does not take it ────────────────────────────────────────────────
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) close(A, g);
  close(B, 'amber-otter'); await later(700);

  // ── at the desk ───────────────────────────────────────────────────────────
  // A reading of the keyboard is kept for five seconds, which `later(6)` steps over.
  desk(true); await later(6); apple.pushes.length = 0;
  const h5 = hold(A, 'swift-wren'); await sleep(2500); const at = apple.pushes.length;
  desk(false); await later(6); const [l1, ...l2] = await fresh(1);
  is('while he is at the desk it waits, and rings when he leaves', [0, 0, h5], [at, l2.length, (await open(l1?.id))[1].id]);
  desk(true); await later(6); hold(A, 'steady-heron'); await sleep(2500); await later(620); desk(false); await later(6); await sleep(2500);
  is('...and not at all when he stayed for ten minutes, as every other push', 0, apple.pushes.length);
  close(A, 'steady-heron');

  // ── Apple, again ──────────────────────────────────────────────────────────
  apple.answer = () => ({ status: 500, reason: 'InternalServerError' });
  const q2 = ask(A, 'calm-finch'), [f1] = await fresh(1);
  apple.answer = () => ({ status: 200 });
  await later(70); const [f2, ...f3] = await fresh(1, 2300);
  is('one Apple did not take is sent again a minute later, as itself', [0, 'n2', 'default', true, q2], [f3.length, f2?.category, f2?.sound, !!f1?.id && f2?.id === f1.id, (await open(f2?.id))[1].id]);
  await A.cli('push', 'apns', '--details', 'on');
  hold(B, 'amber-otter'); const [d1] = await fresh(1);
  is('with the details on it names the ghost, and still not what it asks', [{ title: 'amber-otter needs you', body: 'ghosts on vm' }, 'n1', false], [d1?.alert, d1?.category, JSON.stringify(d1 || {}).includes(SECRET)]);

  // ── the paired machine goes away and comes back ───────────────────────────
  for (const g of ['steady-heron', 'swift-wren', 'calm-finch']) close(A, g);
  await later(700); await B.stop(); await sleep(2500); apple.pushes.length = 0; await B.start();
  const h6 = hold(B, 'amber-otter'), back = await fresh(1, 2500);
  is('a machine that was away rings for what is new there and for nothing it had', [[h6]], [await Promise.all(back.map(async a => (await open(a.id))[1].id))]);

  // ── the app and the browser on one phone ──────────────────────────────────
  // Its sign-in ran out while this check moved the clock.
  await tablet.assert(A.base); put(FROM, '100.64.0.9');
  is('control: the browser subscribes from the app\'s address', 201, (await tablet.api(A.base, 'POST', '/api/push/subscribe', JSON.parse(read(WSUB)))).status); fs.rmSync(FROM);
  await sleep(1300); const had = web().length;
  apple.answer = () => ({ status: 500, reason: 'InternalServerError' });
  hold(A, 'steady-heron'); await until(() => web().length > had); await sleep(1300); apple.pushes.length = 0;
  apple.answer = () => ({ status: 200 });
  await later(70); await sleep(2500);
  is('when Apple does not take it, the browser on that phone is told, once, and the app is not tried again', [['steady-heron'], 0], [web().slice(had).flatMap(p => (p.sessions || []).map(x => x.session)), apple.pushes.length]);
  is('what is asked is in no log and in no file of the alerts', [], [A.log, B.log, path.join(T, 'laptop', 'serve-push-open.json')].filter(f => !read(f) || read(f).includes(SECRET)).map(f => path.basename(f)));
  is('no connection was made off this machine', [], [...new Set(read(path.join(T, 'net.log')).split('\n').filter(l => l && !/^(localhost|127\.0\.0\.1|::1) /.test(l)))]);
} finally {
  for (const k of kids) if (k.exitCode === null) k.kill();
  await sleep(300); apple.close();
  if (process.env.APNS_KEEP) console.error(`kept: ${T}`); else rmDir(T);
}
process.exit(0);
