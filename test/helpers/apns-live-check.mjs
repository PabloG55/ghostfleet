#!/usr/bin/env node
// test/helpers/apns-live-check.mjs — a native app's notifications through a real fleet-serve
// (docs/mobile.md §9), on a throwaway HOME, with a stand-in for Apple and one for a browser's push
// service. The protocol itself is apns-check.mjs; this is the daemon's half and the terminal's:
//
//     node test/helpers/apns-live-check.mjs [root]     one "name <US> want <US> got" row each
//
//   - the settings are typed at a terminal, and a key file others can open is refused there;
//   - a device subscribes behind the same sign-in, with its token and nothing else that counts;
//   - an alert names nothing until the details are turned on, and a tap finds its place by an id;
//   - one device with both kinds is told once, and by the browser when Apple will not take it;
//   - a dead device goes and the others stay; a refused key is said once;
//   - no key, device token or transcript is in a log, a file or an answer;
//   - every connection the daemon and the terminal made was to this machine (net-record.cjs).
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';
import { startApns, makeKey, checkJwt } from './apns-stand-in.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const is = (name, want, got) => console.log(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await sleep(50); } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-apns-live-')));
reapTmux(T);
const HOME = path.join(T, 'home'), CFG = path.join(HOME, '.config', 'ghostfleet'), FLEET = path.join(HOME, '.claude', 'fleet');
const CONFIG = path.join(T, 'serve.json'), AUDIT = path.join(T, 'audit.jsonl'), SLOG = path.join(T, 'serve.log'), NET = path.join(T, 'net.log'), FROM = path.join(T, 'from'), SKEW = path.join(T, 'skew');
for (const d of [CFG, FLEET, path.join(T, 'repo')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(CFG, 'projects'), `acme-api\t${path.join(T, 'repo')}\twork\n`);
fs.writeFileSync(path.join(CFG, 'local-trust'), 'off\n');

const apple = await startApns({ dir: path.join(T, 'tls') });
const keyFile = path.join(T, 'AuthKey_ABC123DEFG.p8'), key = makeKey(keyFile);
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
delete env.CLAUDE_CONFIG_DIR;
Object.assign(env, { HOME, TMUX: '', TMUX_TMPDIR: T, CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT, GHOSTFLEET_PUSH_ALLOW_HTTP: '1',
  GF_TEST_RUN: process.env.GF_TEST_RUN || T, GHOSTFLEET_APNS_ADDR: apple.url, NODE_EXTRA_CA_CERTS: apple.ca,
  NODE_OPTIONS: `--require=${path.join(HERE, 'net-record.cjs')}`, NET_RECORD: NET, NET_FROM: FROM, NET_SKEW: SKEW });
const SERVE = path.join(ROOT, 'bin', 'fleet-serve.mjs');
const terminal = [];                       // everything the command printed, for the row about secrets
// Never spawnSync: the stand-in answers from this process, and would be stopped while it waited.
const cli = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [SERVE, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = ''; for (const o of [p.stdout, p.stderr]) o.setEncoding('utf8').on('data', d => { text += d; });
  p.on('close', (code) => { terminal.push(text); resolve({ code, text }); });
});
const conf = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const D = { a: 'a1'.repeat(32), b: 'b2'.repeat(32), c: 'c3'.repeat(32), d: 'd4'.repeat(32) };
const held = (id) => (conf().clients.find(c => c.id === id)?.push || []);
const tokens = () => conf().clients.flatMap(c => (c.push || []).filter(x => x.kind === 'apns').map(x => Object.keys(D).find(k => x.endpoint === `apns:${D[k]}`))).sort().join('');

let probe = null, server = null;
try {
  const free = net.createServer(); await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port; await new Promise(r => free.close(r));
  const base = `http://localhost:${port}`;
  // No window between pushes and no quiet after a poll: those rules have their own groups, and here
  // they would only make every row wait.
  fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], clients: [],
    rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 }, push: { scan: 1, debounce: 0, quiet_after_poll: 0, at_mac_idle: 0 } }));

  // ── the three rules that need no daemon ───────────────────────────────────
  // HOME is a throwaway here too (isolated.mjs), and importing the file starts nothing.
  const { oneDevice, deviceAddress, openTarget } = await import(path.join(ROOT, 'bin', 'fleet-serve.mjs'));
  is('only a tailnet address says which device it is', ['100.64.0.9', 'fd7a:115c:a1e0::1', '', '', '', ''],
     ['100.64.0.9', 'fd7a:115c:a1e0::1', '127.0.0.1', '192.168.1.9', '203.0.113.9', 'relay:abc'].map(deviceAddress));
  const S = (n, from, kind) => ({ endpoint: n, ...(from ? { from } : {}), ...(kind ? { kind } : {}) });
  const told = (subs, rest) => oneDevice(subs, rest).map(s => s.endpoint + (s.also ? `+${s.also.map(x => x.endpoint)}` : ''));
  is('the app stands for its device, and the browsers of that device wait behind it', ['app+web,web2', 'other'],
     told([S('web', 'x'), S('app', 'x', 'apns'), S('web2', 'x'), S('other', 'y')]));
  is('while Apple is left alone the browser speaks, and an app with no browser stays', ['web', 'alone+'],
     told([S('web', 'x'), S('app', 'x', 'apns'), S('alone', 'y', 'apns')], s => s.endpoint === 'app'));
  is('no address, no guess: both stay', ['web', 'app'], told([S('web'), S('app', '', 'apns')]));
  const e1 = { sock: 'cf-acme-api', project: 'acme-api', session: 'api-2' };
  is('one session opens itself, two open the app, and a named screen wins', ['session api-2', 'home', 'home', 'waiting'],
     [[[e1, { ...e1 }]], [[e1, { ...e1, session: 'api-3' }]], [[]], [[e1], 'waiting']].map(a => (r => [r.open, r.session].filter(Boolean).join(' '))(openTarget(...a))));

  // ── the terminal, before anything is set up ───────────────────────────────
  is('nobody set it up: said, and where to read how', true, /^native app not set up, so only browsers are sent to\. How: docs\/OPERATIONS\.md/m.test((await cli('push')).text));
  is('a flag it does not know, or one with no value, changes nothing', [2, 2, 2, null], [...(await Promise.all([['--kee', 'x'], ['--key'], ['--env', 'staging']].map(a => cli('push', 'apns', ...a)))).map(r => r.code), conf().push.apns ?? null]);
  const half = await cli('push', 'apns', '--key-id', 'ABC123DEFG', '--team-id', 'DEF123GHIJ');
  is('half of it typed: the rest is named', [1, true], [half.code, half.text.includes('NOT READY: missing: the key file (--key), the app\'s bundle id (--bundle-id)')]);

  const log = fs.openSync(SLOG, 'w');
  server = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', log, log], cwd: T });
  fs.closeSync(log);
  if (!await until(async () => (await request(base, 'GET', '/healthz')).status === 200, 20000)) throw new Error(`the throwaway fleet-serve never answered: ${read(SLOG).slice(-400)}`);
  const phone = new Authenticator({ rpId: 'localhost', origin: base }), tablet = new Authenticator({ rpId: 'localhost', origin: base });
  const code = (s) => (s.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
  await phone.enroll(base, code((await cli('enroll', 'phone')).text));
  await tablet.enroll(base, code((await cli('enroll', 'tablet')).text));
  const answers = [];                      // every answer the API gave, for the row about secrets
  const api = async (who, method, route, body) => { const r = await who.api(base, method, route, body); answers.push(r.text); return r; };
  const subscribe = (who, body) => api(who, 'POST', '/api/push/subscribe', { kind: 'apns', ...body });

  // ── the settings ──────────────────────────────────────────────────────────
  const early = await subscribe(phone, { token: D.a });
  is('a server that cannot send does not say a device is on', [409, '', false], [early.status, tokens(), (await api(phone, 'GET', '/api/push/key')).json.apns.ready]);
  fs.chmodSync(keyFile, 0o644);
  const open = await cli('push', 'apns', '--key', keyFile, '--bundle-id', 'com.example.app');
  is('a key file others can open is refused, with the command that fixes it', [1, true], [open.code, open.text.includes(`chmod 600 '${keyFile}'`)]);
  fs.chmodSync(keyFile, 0o600);
  const ready = await cli('push', 'apns');
  is('...which is all it needed', [0, true], [ready.code, /^native app ready: com\.example\.app, production, key ABC123DEFG from .* · 0 devices$/m.test(ready.text)]);
  is('the config holds the path and never the key', { bundle_id: 'com.example.app', key: keyFile, key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ' }, Object.fromEntries(Object.entries(conf().push.apns).sort()));

  // ── the subscription ──────────────────────────────────────────────────────
  is('no sign-in, no subscription: it is the passkey that is asked for', [401, 'passkey'], (r => [r.status, r.json.needs])(await request(base, 'POST', '/api/push/subscribe', { body: { kind: 'apns', token: D.a } })));
  is('what is not a device token is refused', [400, 400, 400, 400], (await Promise.all([{}, { token: 'xyz' }, { token: 'ab'.repeat(300) }, { token: D.a, kind: 'fax' }].map(b => subscribe(phone, b)))).map(r => r.status));
  const sub = await subscribe(phone, { token: D.a.toUpperCase(), workers: true, bundle_id: 'com.example.other', topic: 'com.example.other', environment: 'sandbox', from: '100.64.0.9' });
  is('a device is taken, and is one of one', [201, 1, true], [sub.status, sub.json.subscribed, sub.json.workers]);
  is('...kept as its token and its switch: nothing else in the request counts', [{ kind: 'apns', endpoint: `apns:${D.a}`, at: 0, workers: true }], held('phone').map(x => ({ ...x, at: 0 })));
  const k = (await api(phone, 'GET', '/api/push/key')).json;
  is('the app finds its device by the id it was given; the browser\'s fields do not count it', [true, [{ id: sub.json.id, workers: true }], 0, []], [k.apns.ready, k.apns.devices, k.subscribed, k.devices]);

  // ── a session needs the owner ─────────────────────────────────────────────
  const status = (s) => {
    fs.writeFileSync(path.join(FLEET, '.w1.tmp'), JSON.stringify({ session_id: 'w1', sock: 'cf-acme-api', slot: 'api-2', cwd: '/x/api-2', status: s, transcript: '/tmp/SECRET-CLIENT-NAME.jsonl', note: 'DATABASE_URL is postgres://secret', ts: Math.floor(Date.now() / 1000) }));
    fs.renameSync(path.join(FLEET, '.w1.tmp'), path.join(FLEET, 'w1.json'));
  };
  // One event: the session goes back to work, a scan sees that, and it stops on the owner again.
  // `want` is what says the daemon is done with it: so many pushes at the stand-in, or a line of its
  // log. A machine too busy to have scanned in between has made no event, and is given longer.
  const event = async (want, settle = 250) => {
    let mark = 0;
    for (const wait of [1300, 3000, 6000]) {
      status('working'); await sleep(wait);
      apple.pushes.length = 0; mark = read(SLOG).length;
      status('need-you');
      if (await until(() => (want instanceof RegExp ? want.test(read(SLOG).slice(mark)) : apple.pushes.length >= want), 4000)) break;
    }
    await sleep(settle);
    return read(SLOG).slice(mark);
  };
  const line = await event(1);
  const p = apple.pushes[0], b = JSON.parse(p?.body || '{}');
  is('a session that needs the owner reaches the app, once', [1, D.a], [apple.pushes.length, p?.device]);
  is('...for the bundle id of the SERVER\'s config', 'com.example.app', p?.headers['apns-topic']);
  is('...signed with the key in the file', 'verified', checkJwt(p?.headers.authorization, key.pub).sig);
  is('...saying only that: Apple can read it', { alert: { title: 'A session needs you', body: 'Open the app to see it', 'title-loc-key': 'A session needs you', 'loc-key': 'Open the app to see it' }, sound: 'default' }, b.aps);
  is('...and an id, and nothing else', [['aps', 'id'], true], [Object.keys(b).sort(), /^[A-Za-z0-9_-]{22}$/.test(b.id || '')]);
  is('the log has the one trace of it, with the id Apple knows it by', true, line.includes(`push: -> phone (native app) kind=needs-you n=1 id=${p?.headers['apns-id']}`));
  const at = async (who, id) => { const r = await api(who, 'GET', `/api/push/open?id=${id}`); return [r.status, r.json.open, r.json.project, r.json.session]; };
  is('a tap finds the session by the id', [200, 'session', 'acme-api', 'api-2'], await at(phone, b.id));
  is('...which another client cannot, nor anybody with no sign-in, nor a made-up one', [404, 401, 404],
     [(await at(tablet, b.id))[0], (await request(base, 'GET', `/api/push/open?id=${b.id}`)).status, (await at(phone, 'AAAAAAAAAAAAAAAAAAAAAA'))[0]]);

  // ── the details, and four devices with four answers ───────────────────────
  is('the details are one setting', [0, true], (r => [r.code, r.text.includes('names the project and the session, which Apple can read')])(await cli('push', 'apns', '--details', 'on')));
  for (const d of ['b', 'c']) await subscribe(phone, { token: D[d], workers: true });
  await subscribe(tablet, { token: D.d, workers: true });
  apple.answer = (x) => ({ [D.b]: { status: 410, reason: 'Unregistered' }, [D.c]: { status: 400, reason: 'BadDeviceToken' } })[x.device] || { status: 200 };
  await event(4);
  is('with them on it says what the web app\'s says', { title: 'api-2 needs you', body: 'acme-api' }, JSON.parse(apple.pushes[0]?.body || '{}').aps?.alert);
  is('...and still nothing of the session\'s own', [], ['SECRET', 'DATABASE_URL', '/x/', 'cf-acme'].filter(x => apple.pushes.some(y => y.body.includes(x))));
  is('410 and BadDeviceToken remove that device and nothing else', [4, 'ad'], [apple.pushes.length, tokens()]);
  await cli('push', '--detail', 'anonymous');
  await event(2);
  is('...and "anonymous" is anonymous here too', ['A session needs you'], [...new Set(apple.pushes.map(x => JSON.parse(x.body).aps.alert.title))]);
  await cli('push', '--detail', 'named');

  // ── a device that signs in again, or as somebody else ─────────────────────
  await subscribe(phone, { token: D.d, workers: true });
  is('one token is one device, whoever it signed in as last', [['a', 'd'], []], [['a', 'd'].filter(x => held('phone').some(y => y.endpoint.endsWith(D[x]))), held('tablet')]);
  const off = await api(phone, 'POST', '/api/push/unsubscribe', { kind: 'apns', token: D.d });
  is('off takes it away', [200, 1, 'a'], [off.status, off.json.removed, tokens()]);

  // ── one phone with both kinds ─────────────────────────────────────────────
  const WEB = path.join(T, 'web.jsonl'), WSUB = path.join(T, 'web-sub.json');
  probe = spawn(process.execPath, [path.join(HERE, 'push-probe.mjs'), '--port', '0', '--status', '201', '--sub', WSUB, '--out', WEB], { stdio: 'ignore' });
  await until(() => fs.existsSync(WSUB));
  const w = await api(phone, 'POST', '/api/push/subscribe', { ...JSON.parse(read(WSUB)), workers: true });
  is('the browser on it subscribes as ever, and counts only itself', [201, 1], [w.status, w.json.subscribed]);
  const web = () => read(WEB).split('\n').filter(Boolean).length;
  await event(1); await until(() => web() >= 1);
  is('with nothing that says it is one device, both are told', [1, 1], [apple.pushes.length, web()]);
  // Both again, from one address of a tailnet (NET_FROM: this daemon has only loopback to be called on).
  fs.writeFileSync(FROM, '100.64.0.9');
  await subscribe(phone, { token: D.a, workers: true });
  await api(phone, 'POST', '/api/push/subscribe', { ...JSON.parse(read(WSUB)), workers: true });
  fs.rmSync(FROM);
  is('a subscription made over a tailnet keeps the address it came from', ['100.64.0.9', '100.64.0.9'], held('phone').map(x => x.from));
  await event(1, 1300);
  is('one tailnet address is one device: the app is told and the browser is not', [1, 1], [apple.pushes.length, web()]);
  apple.answer = () => 'drop';
  const maybe = await event(/may have arrived/, 1300);
  is('a push that may have arrived is not sent again, by either', [1, 1, 1], [apple.pushes.length, web(), (maybe.match(/may have arrived, so it is not sent again/g) || []).length]);

  // ── a key Apple refuses ───────────────────────────────────────────────────
  apple.answer = () => ({ status: 403, reason: 'InvalidProviderToken' });
  const before = read(SLOG).length;
  await event(1); await until(() => web() >= 2);
  is('Apple refuses the key: the browser on that phone is told instead', [1, 2], [apple.pushes.length, web()]);
  await event(/push: -> phone kind=/);
  is('...and speaks for it from then on, with Apple left alone', [0, 3], [apple.pushes.length, web()]);
  // 17 minutes on, the rest is over (NET_SKEW): Apple is asked again, and refuses again.
  fs.writeFileSync(SKEW, '1020');
  await event(1); await until(() => web() >= 4);
  is('a quarter of an hour later Apple is asked again, and the browser told again', [1, 4], [apple.pushes.length, web()]);
  is('...and the log has said it once in all', 1, (read(SLOG).slice(before).match(/Apple refuses to send — HTTP 403 InvalidProviderToken/g) || []).length);
  is('...and `fleet-serve push` every time', [true, true], (t => [/Apple {4}last answer .*: HTTP 403 InvalidProviderToken/.test(t), t.includes('Apple does not accept the key')])((await cli('push')).text));

  // ── a test from the terminal ──────────────────────────────────────────────
  apple.answer = () => ({ status: 200 }); apple.pushes.length = 0;
  const test = await cli('push', '--test');
  is('a test asks Apple even then, and says what it answered', [0, 1, true], [test.code, apple.pushes.length, /^phone {2}native app: HTTP 200 — accepted; the phone should buzz$/m.test(test.text)]);
  is('...and the browser\'s own path as well', 5, web());
  is('...and that is the last answer now', true, /Apple {4}last answer .*: HTTP 200, accepted/.test((await cli('push')).text));
  // ── what was never written down, and where it all went ────────────────────
  const files = fs.readdirSync(T).filter(f => fs.statSync(path.join(T, f)).isFile() && !f.endsWith('.p8'));
  const everything = [...files.map(f => [f, read(path.join(T, f))]), ['terminal', terminal.join('\n')], ['the API', answers.join('\n')]];
  is('control: the files looked in are there', true, ['serve.json', 'serve.log', 'audit.jsonl', 'serve-apns.json', 'serve-push-open.json'].every(f => files.includes(f)));
  is('the key is in none of them', [], everything.filter(([, t]) => [...key.secrets, 'PRIVATE KEY'].some(x => t.includes(x))).map(x => x[0]));
  is('...nor a signed token', [], everything.filter(([, t]) => /eyJhbGciOiJFUzI1NiIsImtpZCI6/.test(t)).map(x => x[0]));
  is('a device token is in serve.json alone', ['serve.json'], everything.filter(([, t]) => Object.values(D).some(x => t.toLowerCase().includes(x))).map(x => x[0]));
  is('both new files are for this account only', ['600', '600'], ['serve-apns.json', 'serve-push-open.json'].map(f => (fs.statSync(path.join(T, f)).mode & 0o777).toString(8)));
  await cli('push', 'apns', 'off');
  is('off forgets the settings and leaves the key where it was', [null, true], [conf().push.apns, fs.existsSync(keyFile)]);
  const went = [...new Set(read(NET).split('\n').filter(Boolean))];
  is('control: the recorder saw the daemon go to the stand-in', true, went.includes(`127.0.0.1 ${apple.port}`));
  is('no connection was made off this machine', [], went.filter(x => !/^(localhost|127\.0\.0\.1|::1) /.test(x)));
} finally {
  if (probe) probe.kill();
  if (server) { server.kill(); await Promise.race([new Promise(r => server.once('exit', r)), sleep(5000)]); }
  apple.close();
  if (process.env.APNS_KEEP) console.error(`kept: ${T}`); else rmDir(T);
}
process.exit(0);
