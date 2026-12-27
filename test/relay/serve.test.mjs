// test/relay/serve.test.mjs — the relay listener inside a real fleet-serve (docs/relay.md §9, §15).
//
// A real daemon, in its own HOME and config, joined to the dumb router (test/helpers/
// relay-router.mjs), with a node phone (relay-phone.mjs) pairing and signing in exactly as the
// bootstrap will. Every row is asserted beside the acceptance it mirrors: a listener that refused
// everything would pass each "is refused" row, and the rows that pair, sign in and get a 200 are
// what make that visible.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startRouter } from '../helpers/relay-router.mjs';
import { TestPhone, PhoneError } from '../helpers/relay-phone.mjs';
import { Authenticator, request } from '../helpers/serve-client.mjs';
import { stopChild, stillRunning } from '../helpers/serve-up.mjs';
import { qrIn } from '../helpers/term-cells.mjs';
import * as PEERS from '../../lib/peers.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import { createRequire } from 'node:module';

// Every QR here is read by jsQR, which shares no code with lib/qr.mjs: a code its own writer
// reads back proves nothing. Rows of booleans (true = dark), a quiet zone added when there is none.
const jsQR = createRequire(import.meta.url)('jsqr');
function decodeQr(m, quiet = 4, s = 4) {
  const n = (m.length + quiet * 2) * s, px = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = m[Math.floor(y / s) - quiet]?.[Math.floor(x / s) - quiet] ? 0 : 255;
    px.set([v, v, v, 255], (y * n + x) * 4);
  }
  return jsQR(px, n, n)?.data ?? null;
}
// The terminal's QR, read back from the colours it painted: two rows of modules a line.
const terminalQrRows = (out) => { const q = qrIn(out); return q.m.slice(0, q.width); };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVE = path.join(ROOT, 'bin/fleet-serve.mjs');
const HOLD = path.join(ROOT, 'test/helpers/hold-key-import.mjs');
const CLIENT_HOST = 'relay-client.example';
const CLIENT = `https://${CLIENT_HOST}`;
const b64u = (u) => Buffer.from(u).toString('base64url');

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-serve-'));
const env = (() => {
  const e = { ...process.env, HOME: path.join(D, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(D, 'serve.json'),
    GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
    SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100' };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete e[k];
  return e;
})();
fs.mkdirSync(env.HOME, { recursive: true });
const RELAY = path.join(D, 'relay');

const cli = (...args) => new Promise((res) => execFile(process.execPath, [SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
// The same in a window of a size: a pipe has none, so one is put on its stdout.
const cliIn = ([cols, rows], ...args) => new Promise((res) => execFile(process.execPath, [`--import=data:text/javascript,process.stdout.columns=${cols};process.stdout.rows=${rows}`, SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const status = () => readJson(path.join(RELAY, 'status.json'));
// ONE READ, THEN EVERY QUESTION ABOUT IT. The daemon replaces this file whenever its link changes,
// so two reads can straddle a change: `status().state === 'up' && status().since > t` was true of
// no moment at all when the first read was the old link's `up` and the second the `stopped` that
// followed it. The row went on with no link at the relay, and a phone was told `offline`.
const linkUp = (more) => { const s = status(); return s?.state === 'up' && more(s); };
const relayJson = () => readJson(path.join(RELAY, 'relay.json'));

let router, PORT, LBASE, LHOST, LORIGIN, daemon = null, daemonLog = '';
async function startDaemon(tag, { node = [], more = {} } = {}) {
  const out = fs.openSync(path.join(D, `serve.${tag}.log`), 'w');
  daemon = spawn(process.execPath, [...node, SERVE], { env: { ...env, ...more }, stdio: ['ignore', out, out] });
  daemonLog = path.join(D, `serve.${tag}.log`);
  // Each wait ends as soon as the daemon has exited, with what it said (serve-up.mjs says why).
  await until('the daemon to answer', async () => {
    stillRunning(daemon, daemonLog);
    return (await request(LBASE, 'GET', '/healthz').catch(() => ({ status: 0 }))).status === 200;
  }, 15000);
  await until('the relay link to come up', () => { stillRunning(daemon, daemonLog); return linkUp((s) => s.pid === daemon.pid); }, 10000);
}
async function stopDaemon() {
  if (!daemon) return;
  const d = daemon; daemon = null;
  await stopChild(d);                       // at once for a daemon that has already exited
}

// The browser at http://localhost:<port>, exactly: the shape local trust is given to.
const browser = () => ({ host: LHOST, origin: LORIGIN, 'user-agent': 'Mozilla/5.0', accept: '*/*', 'sec-fetch-site': 'same-origin' });

// ── setup: a config, a join, a daemon, and one phone paired through it ──────
let machine, pin, phone, device, phoneToken;
let mac;                                    // a passkey at localhost, for the QR gate's token rows

test.before(async () => {
  router = await startRouter();
  PORT = await freePort();
  LBASE = `http://127.0.0.1:${PORT}`; LHOST = `localhost:${PORT}`; LORIGIN = `http://localhost:${PORT}`;
  assert.equal((await cli('init', '--bind', '127.0.0.1', '--port', String(PORT))).code, 0);
  const c = readJson(env.GHOSTFLEET_SERVE_CONFIG);
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c, null, 2));
  const j = await cli('relay', 'join', router.url, 'invite-for-the-test', '--client', CLIENT);
  assert.equal(j.code, 0, j.err);
  machine = relayJson().machine;
  await startDaemon('a');
  // A passkey made at localhost, as the desktop client's would be.
  mac = new Authenticator({ rpId: 'localhost', origin: LORIGIN, host: LHOST });
  const code = ((await cli('enroll', 'desk')).out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
  assert.equal((await mac.enroll(LBASE, code)).status, 200);
});
test.after(async () => {
  await stopDaemon();
  await router?.close();
  fs.rmSync(D, { recursive: true, force: true });
});

async function openPairing() {
  const r = await cli('relay', 'pair', '--name', 'acme-api');
  assert.equal(r.code, 0, r.err);
  const link = r.out.match(/https:\/\/\S+#\S+/)[0];
  return TestPhone.parseLink(link);
}
const connect = (p, extra = {}) => p.connect({ relayUrl: router.url, machine, pin, ...extra });

test('a phone pairs through the real daemon: the QR link, the code, the passkey on the same session', async () => {
  const L = await openPairing();
  assert.equal(L.host, CLIENT_HOST, 'the link opens the bootstrap');
  assert.equal(L.machine, machine);
  assert.equal(L.name, 'acme-api');
  pin = L.pin;
  phone = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const tun = await connect(phone, { code: L.code });
  const done = await tun.pair('test phone');
  assert.equal(done.t, 'auth_ok', JSON.stringify(done));
  assert.ok(done.token, 'pairing ends signed in');
  device = done.device; phoneToken = done.token;
  const r = await tun.request('GET', '/api/pairs');
  assert.equal(r.status, 200, 'the tunnel carries a signed-in request');
  tun.close();
  // ...and the machine holds what it should: a device, and a client whose one passkey is the
  // bootstrap host's.
  const rj = relayJson();
  assert.equal(rj.devices.length, 1);
  assert.equal(rj.devices[0].pending, undefined);
  assert.equal(rj.pair, null, 'the window is spent');
  const cl = readJson(env.GHOSTFLEET_SERVE_CONFIG).clients.find((x) => x.id === `relay-${device}`);
  assert.equal(cl.creds.length, 1);
  assert.equal(cl.creds[0].rp_id, CLIENT_HOST);
  // The pairing is audited, and the row says it came through the relay.
  const rows = fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const enrol = rows.find((x) => x.verb === 'enroll' && x.client === `relay-${device}`);
  assert.equal(enrol.via, 'relay');
  assert.equal(enrol.device, device);
  const d = await cli('relay', 'devices');
  assert.match(d.out, new RegExp(`${device}\\s+test phone`));
});

test('the code is good once: a second phone with the same link is refused', async () => {
  const L = await openPairing();
  const a = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const t = await connect(a, { code: L.code });
  const ok = await t.pair('second');
  assert.equal(ok.t, 'auth_ok');
  t.close();
  const b = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  await assert.rejects(connect(b, { code: L.code }), (e) => e instanceof PhoneError && (e.code === 'no_answer' || e.code === 'pair_refused'));
  await cli('relay', 'revoke', relayJson().devices.find((x) => x.name === 'second').id);
});

// ── the passkey step, left and come back to (§6.2) ─────────────────────────
// A phone that proved the code and lost its session before its passkey. Nothing here waits for a
// clock: the session ends because the phone goes, and the window's end is moved in relay.json.
const half = (name) => relayJson().devices.find((x) => x.name === name);
// UNDOING A PAIRING IS TWO WRITES: the device goes from relay.json, and then its client from
// serve.json. Seeing the first says nothing about the second, so a test that has waited for the
// device waits for the client too. Asserted at once, it failed on a runner slow enough to be
// caught between the two.
const hasClient = (id) => readJson(env.GHOSTFLEET_SERVE_CONFIG).clients.some((x) => x.id === `relay-${id}`);
const editRelay = (fn) => {
  const file = path.join(RELAY, 'relay.json'), cur = relayJson();
  fn(cur);
  fs.writeFileSync(`${file}.swap`, JSON.stringify(cur), { mode: 0o600 }); fs.renameSync(`${file}.swap`, file);
};
// Gone: the relay has told the machine, ahead of anything a later connection sends on that link.
const leave = async (t) => {
  const { streams } = router.machines.get(machine), n = streams.size;
  t.close();
  await until('the relay to see the phone go', () => streams.size < n);
};
async function leftHalfway(name) {
  const L = await openPairing(), end = relayJson().pair.exp;
  const a = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const t = await connect(a, { code: L.code });
  const p = await t.offer(name);
  assert.ok(p.challenge, JSON.stringify(p));
  assert.ok(half(name)?.pending, 'paired, its passkey still to come');
  await leave(t);
  return { L, a, p, end };
}

test('a phone that lost its session before its passkey comes back by its own key and finishes, on a new challenge', async () => {
  const { L, a, p, end: whole } = await leftHalfway('halfway');
  assert.equal(relayJson().pair, null, 'the code it used stays spent');
  assert.equal(half('halfway').exp, whole, 'its time is the window\'s own');
  // Most of it already gone: a fresh five minutes would be the same second as the window's end here.
  const end = whole - 240;
  editRelay((cur) => { for (const d of cur.devices) if (d.pending) d.exp = end; });
  const t = await connect(a);                                    // no code: IK, with the device key
  const again = await t.offer('halfway');
  assert.equal(again.t, 'paired', JSON.stringify(again));
  assert.equal(again.device, p.device, 'the same device, not a second one');
  assert.notEqual(again.challenge, p.challenge, 'a challenge of this session\'s own');
  assert.equal(half('halfway').exp, end, 'and coming back adds none');
  assert.ok(again.left > 0 && again.left <= end - Math.floor(Date.now() / 1000) + 1, `${again.left} seconds left`);
  // The first session's challenge is not good in this one.
  const stale = await t.register(p.challenge);
  assert.equal(stale.t, 'auth_fail', JSON.stringify(stale));
  const ok = await t.register(stale.challenge);
  assert.equal(ok.t, 'auth_ok', JSON.stringify(ok));
  assert.equal((await t.request('GET', '/api/pairs')).status, 200, 'and it is signed in');
  assert.deepEqual(Object.keys(half('halfway')).filter((k) => /pending|exp|tries|first/.test(k)), [], 'nothing of the half pairing is left on the device');
  // The code itself still opens nothing, for this phone or for another.
  for (const x of [a, await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT })])
    await assert.rejects(connect(x, { code: L.code }), (e) => e instanceof PhoneError && (e.code === 'no_answer' || e.code === 'pair_refused'));
  t.close();
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('while a phone is halfway, no other phone gets in: not by the same code, and not without one', async () => {
  const { L, p } = await leftHalfway('halfway');
  const b = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  await assert.rejects(connect(b, { code: L.code }), (e) => e instanceof PhoneError && (e.code === 'no_answer' || e.code === 'pair_refused'));
  const t = await connect(b);
  assert.equal((await t.next((h) => h.t === 'bye')).header.reason, 'unknown_device');
  assert.equal(relayJson().devices.filter((x) => x.pending).length, 1);
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('a phone halfway through pairing can finish and do nothing else: a read, a token and an assertion each end its session', async () => {
  const { a, p } = await leftHalfway('halfway');
  for (const rec of [{ t: 'req', id: 'r1', method: 'GET', path: '/api/pairs', headers: {}, end: true }, { t: 'auth', token: phoneToken }, { t: 'assert', id: 'x' }, { t: 'recheck', id: 'r1', idem: 'x' }]) {
    const t = await connect(a);
    await t.send(rec);
    await assert.rejects(t.next((h) => h.t !== 'pong'), (e) => e.code === 'closed', `${rec.t} was answered`);
  }
  // The control: the same phone, the same moment, and the one thing it may do.
  const t = await connect(a);
  assert.equal((await t.offer('halfway')).t, 'paired');
  t.close();
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('a half pairing ends with its window: the device and its client go, and its key opens nothing', async () => {
  const { a, p } = await leftHalfway('halfway');
  assert.ok(hasClient(p.device), 'kept until then');
  editRelay((cur) => { cur.devices.find((x) => x.id === p.device).exp = Math.floor(Date.now() / 1000) - 1; });
  await until('the half-paired device to be undone', () => !half('halfway'));
  await until('its client to go with it', () => !hasClient(p.device));
  const again = await connect(a);
  assert.equal((await again.next((h) => h.t === 'bye')).header.reason, 'unknown_device');
});

test('its last session may finish past the window\'s end, and no new one starts', async () => {
  const { a, p } = await leftHalfway('halfway');
  const t = await connect(a);
  const again = await t.offer('halfway');
  editRelay((cur) => { cur.devices.find((x) => x.id === p.device).exp = Math.floor(Date.now() / 1000) - 1; });
  const late = await connect(a);
  assert.equal((await late.next((h) => h.t === 'bye')).header.reason, 'unknown_device', 'its key opens no session now');
  assert.equal((await t.register(again.challenge)).t, 'auth_ok', 'the one that was open finishes');
  t.close();
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('three refused passkeys end a pairing, whichever sessions they came in', async () => {
  const { a, p } = await leftHalfway('halfway');
  for (let i = 0; i < 2; i++) {
    const t = await connect(a);
    assert.equal((await t.offer('halfway')).t, 'paired');
    const r = await t.register('not-the-challenge');
    assert.ok(r.t === 'auth_fail' && r.challenge, JSON.stringify(r));
    await leave(t);
  }
  const t = await connect(a);
  await t.offer('halfway');
  await assert.rejects(t.register('not-the-challenge'), (e) => e.code === 'closed', 'the third ends the session it came in');
  assert.equal((await t.next((h) => h.t === 'bye')).header.reason, 'pair_closed');
  await until('the pairing to be undone', () => !half('halfway'));
  await until('its client to go with it', () => !hasClient(p.device));
});

test('a phone that made its passkey and never heard the answer is told it is done, and signs in with it', async () => {
  const { a, p } = await leftHalfway('halfway');
  const t = await connect(a);
  await t.register((await t.offer('halfway')).challenge);        // the answer the phone will say it never saw
  await leave(t);
  const back = await connect(a);
  const r = await back.offer('halfway');
  assert.deepEqual([r.t, r.done, r.device, 'challenge' in r], ['paired', true, p.device, false], JSON.stringify(r));
  assert.equal(r.cred, readJson(env.GHOSTFLEET_SERVE_CONFIG).clients.find((x) => x.id === `relay-${p.device}`).creds[0].id, 'and which passkey it was');
  assert.equal((await back.request('GET', '/api/pairs')).status, 401, 'told, and not signed in by it');
  assert.equal((await back.unlock()).t, 'auth_ok');
  back.close();
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('a half pairing outlives a daemon restart, and one an older version left with no end does not', async () => {
  const { a, p } = await leftHalfway('halfway');
  await stopDaemon();
  editRelay((cur) => { cur.devices.push({ id: 'devOldHalf', pub: 'x', client: 'relay-devOldHalf', name: 'old half', created: 0, pending: true }); });
  await startDaemon('half');
  await until('the one with no end to be undone', () => !half('old half'));
  const t = await connect(a);
  const done = await t.pair('halfway');
  assert.equal(done.t, 'auth_ok', JSON.stringify(done));
  t.close();
  assert.equal((await cli('relay', 'revoke', p.device)).code, 0);
});

test('wrong codes do not close the window: the right one pairs after them, and that closes it', async () => {
  const L = await openPairing();
  for (let i = 0; i < 6; i++) {
    const x = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
    await assert.rejects(connect(x, { code: P.codeText(Buffer.alloc(16, i + 1)) }), (e) => e instanceof PhoneError && e.code !== 'bad_code');
  }
  assert.match((await cli('relay', 'status')).out, /pairing\s+open, \d+s left\n/);
  const t = await connect(await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT }), { code: L.code }), done = await t.pair('acme-web');
  assert.equal(done.t, 'auth_ok', JSON.stringify(done));
  t.close();
  assert.equal(relayJson().pair, null);
  await assert.rejects(connect(await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT }), { code: L.code }), PhoneError);
  assert.match((await cli('relay', 'status')).out, /pairing\s+closed/);
  assert.equal((await cli('relay', 'revoke', done.device)).code, 0);
});

test('relay pair draws the link as a QR as enroll does: on a terminal or with --qr, and not into a pipe', async () => {
  const plain = await cli('relay', 'pair', '--name', 'acme-api');
  assert.equal(plain.code, 0, plain.err);
  assert.equal(terminalQrRows(plain.out).length, 0, 'piped and not asked for, there is no QR');
  const r = await cli('relay', 'pair', '--name', 'acme-api', '--qr');
  assert.equal(r.code, 0, r.err);
  const link = r.out.match(/https:\/\/\S+#\S+/)[0];
  const m = terminalQrRows(r.out);
  assert.ok(m.length > 20, `a QR was drawn (${m.length} rows)`);
  assert.equal(decodeQr(m, 0), link, 'the QR holds the link printed under it');
  // Below it a phone's camera is told what else there is, and the window named gets one with no block
  // glyph, with every line under it, wrapped, and a prompt still on the screen.
  const [cols, rows] = r.out.match(/If it does not read, open the link\. A window of (\d+)x(\d+) draws a larger one\./).slice(1).map(Number);
  const b = await cliIn([cols, rows], 'relay', 'pair', '--name', 'acme-api', '--qr'), q = qrIn(b.out);
  assert.equal(q.glyphs, ' ', 'no block glyph where the window has the room');
  const now = b.out.match(/https:\/\/\S+#\S+/)[0];
  assert.equal(decodeQr(q.m, 0), now, 'and it reads');
  const tall = b.out.replace(/\n$/, '').split('\n').slice(q.at[0]).reduce((n, l) => n + Math.max(1, Math.ceil(l.replace(/\x1b\[[0-9;]*m/g, '').length / cols)), 0) + 1;
  assert.ok(tall <= rows, `${tall} lines from the QR's top to the prompt, in ${rows}`);
  // And it is the window that is open now: the code in it pairs.
  const L = TestPhone.parseLink(now);
  const x = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const t = await connect(x, { code: L.code });
  const done = await t.pair('acme-web');
  assert.equal(done.t, 'auth_ok', JSON.stringify(done));
  t.close();
  assert.equal((await cli('relay', 'revoke', done.device)).code, 0);
});

test('a tunnel request shaped like a local browser gets no local trust; the real localhost listener does', async () => {
  // The control: the same shape on the localhost listener is let in without a passkey.
  const direct = await request(LBASE, 'GET', '/api/pairs', { headers: browser() });
  assert.equal(direct.status, 200, 'local trust is on in this daemon');
  // Through the tunnel, a session that has not signed in, sending every header a phone may.
  const t = await connect(phone);
  const r = await t.request('GET', '/api/pairs', { headers: browser() });
  assert.equal(r.status, 401, 'no local trust through the relay');
  assert.equal(r.json?.needs, 'passkey');
  // ...and the terminal's local ticket path is the same: no local anything.
  const tk = await t.request('POST', '/api/term/open', { headers: browser(), body: { project: 'acme-api' } });
  assert.equal(tk.status, 401);
  t.close();
});

test('a relay whose client origin stops parsing answers to no Host: a tunnel request is refused at the Host gate, not let past it', async () => {
  // The machine writes each tunnel request's Host from the relay's client origin; a relay that is off
  // or unreadable writes none, and a listener that answers to no name used to skip the check.
  const file = path.join(RELAY, 'relay.json');
  const put = (text) => { fs.writeFileSync(`${file}.swap`, text, { mode: 0o600 }); fs.renameSync(`${file}.swap`, file); };
  const keep = fs.readFileSync(file, 'utf8');
  const t = await connect(phone);
  assert.equal((await t.request('GET', '/api/pairs', { headers: browser() })).status, 401, 'the relay\'s own Host is past the gate: this is the passkey');
  try {
    put(JSON.stringify({ ...JSON.parse(keep), client_origin: 'http://relay-client.example/not-an-origin' }));
    const r = await t.request('GET', '/api/pairs', { headers: browser() });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.deepEqual(r.json, { ok: false, error: 'unexpected Host' });
  } finally { put(keep); }
  t.close();
  const again = await connect(phone);
  assert.equal((await again.request('GET', '/api/pairs', { headers: browser() })).status, 401, 'and with the relay put back, its Host is let past the gate again');
  again.close();
});

test('the tunnel signs in: a stored token first, then a passkey on this session\'s challenge', async () => {
  const t = await connect(phone);
  const a = await t.unlock({ token: phoneToken });
  assert.equal(a.t, 'auth_ok', 'the token minted at pairing opens a new session');
  assert.equal((await t.request('GET', '/api/pairs')).status, 200);
  t.close();
  const u = await connect(phone);
  const b = await u.unlock({ token: 'not-a-token' });
  assert.equal(b.t, 'auth_ok', 'a passkey assertion signs in when the token does not');
  assert.ok(b.token);
  phoneToken = b.token;
  u.close();
});

// A phone that is not signed in is refused, and refusals are not kept: 260 of them once pushed out
// what a change of another phone had done. Of a refused change it is still sure that it did not run.
test('what a change did is kept for a phone that is signed in, and only then', async () => {
  const t = await connect(phone);
  const post = async (idem) => (await t.request('POST', '/api/push/unsubscribe', { body: { endpoint: 'https://push.example/none' }, idem })).status;
  const asked = async (idem, beat) => { await t.send({ t: 'recheck', id: idem, idem, beat }); const { ran, sure } = (await t.next((h) => h.t === 'rechecked' && h.id === idem)).header; return { ran, sure }; };
  await t.send({ t: 'auth', token: '' });
  const { beat, challenge } = (await t.next((h) => h.t === 'need_passkey')).header;
  assert.equal(await post('locked-change'), 401);
  assert.deepEqual(await asked('locked-change', beat), { ran: false, sure: true });
  assert.equal((await t.assert(challenge)).t, 'auth_ok');
  assert.equal(await post('signed-change'), 200);
  assert.deepEqual(await asked('signed-change', beat), { ran: true, sure: undefined });
  t.close();
});

// The security half of the 15-second ping: it holds the connection and never the sign-in. Beside it,
// what does move the end, so a daemon that never moved it would not pass for one that is careful.
test('a ping is not a request: the sign-in runs out under it, and the passkey is asked for', async () => {
  const ttl = (s) => {
    const c = readJson(env.GHOSTFLEET_SERVE_CONFIG);
    if (s) c.session_ttl = s; else delete c.session_ttl;
    fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c, null, 2));
  };
  const t = await connect(phone);
  try {
    assert.equal((await t.unlock({ token: 'not-a-token' })).t, 'auth_ok');
    const ends = async () => Number((await t.request('GET', '/api/pairs')).headers['x-session-expires']);
    const first = await ends();
    assert.ok(first > 0);
    await until('a request to move the end of the sign-in', async () => (await ends()) > first);
    ttl(2);
    const b = await t.unlock({ token: 'not-a-token' });
    assert.equal(b.t, 'auth_ok');
    let n = 0;
    await until('the sign-in to end with nothing sent but pings', async () => {
      await t.send({ t: 'ping', n: ++n });
      await t.next((h) => h.t === 'pong' && h.n === n);
      return Date.now() / 1000 > b.expires_at + 1;
    }, 15000);
    assert.equal(t.closed, null, 'the connection is still up');
    assert.equal((await t.request('GET', '/api/pairs')).status, 401, 'the sign-in is not');
    await t.send({ t: 'auth', token: b.token });
    assert.equal((await t.next((h) => h.t === 'auth_ok' || h.t === 'need_passkey')).header.t, 'need_passkey', 'and its token opens nothing: the passkey is asked for');
  } finally { ttl(null); t.close(); }
});

test('an assertion is good in its own session only', async () => {
  const A = await connect(phone), B = await connect(phone);
  await A.send({ t: 'auth', token: '' });
  const na = await A.next((h) => h.t === 'need_passkey');
  await B.send({ t: 'auth', token: '' });
  await B.next((h) => h.t === 'need_passkey');
  // A's challenge, signed, sent in B: refused, though the signature and the device are good.
  const cross = await B.assert(na.header.challenge);
  assert.equal(cross.t, 'auth_fail', 'a challenge from another session');
  assert.match(cross.reason, /challenge/);
  // The same, the other way round, is what works: a new challenge in A.
  await A.send({ t: 'auth', token: '' });
  const na2 = await A.next((h) => h.t === 'need_passkey');
  assert.equal((await A.assert(na2.header.challenge)).t, 'auth_ok');
  // X-Fleet-Assertion too: a challenge from /api/auth/challenge in A, used on a verb in B.
  const ch = await A.request('GET', '/api/auth/challenge');
  assert.equal(ch.status, 200);
  assert.equal(ch.json.rp_id, CLIENT_HOST);
  assert.deepEqual(ch.json.allow.map((x) => x.id), [phone.passkey.credentialId], 'only this device\'s passkey is offered');
  await B.send({ t: 'auth', token: phoneToken });
  assert.equal((await B.next((h) => h.t === 'auth_ok' || h.t === 'need_passkey')).header.t, 'auth_ok');
  A.close(); B.close();
});

test('over the relay a passkey must verify the person, not just a touch', async () => {
  const t = await connect(phone);
  await t.send({ t: 'auth', token: '' });
  const n = await t.next((h) => h.t === 'need_passkey');
  const g = phone.passkey.getResult(n.header.challenge);
  // Rebuild with UP only: the same authenticator, signing an authData without the UV bit.
  const ad = phone.passkey.authData({ flags: 0x01 });
  const sig = phone.passkey.sign(ad, Buffer.from(g.clientDataJSON));
  await t.send({ t: 'assert', id: b64u(g.rawId), client_data: b64u(g.clientDataJSON), authenticator_data: b64u(ad), signature: b64u(sig) });
  const r = await t.next((h) => h.t === 'auth_ok' || h.t === 'auth_fail');
  assert.equal(r.header.t, 'auth_fail');
  assert.match(r.header.reason, /user verification/);
  await t.send({ t: 'auth', token: '' });
  const n2 = await t.next((h) => h.t === 'need_passkey');
  assert.equal((await t.assert(n2.header.challenge)).t, 'auth_ok', 'the same passkey with UV is let in');
  t.close();
});

test('tokens do not cross: a tunnel token is dead on localhost, and a localhost token opens no tunnel', async () => {
  // The desk's token, made at localhost, offered inside a tunnel.
  const t = await connect(phone);
  await t.send({ t: 'auth', token: mac.token });
  assert.equal((await t.next((h) => h.t === 'auth_ok' || h.t === 'need_passkey')).header.t, 'need_passkey');
  t.close();
  // The phone's tunnel token, offered at localhost by a request that is not local trust.
  const off = { ...browser(), 'x-not-a-browser': '1' };
  assert.equal((await request(LBASE, 'GET', '/api/pairs', { headers: { ...off, authorization: `Bearer ${phoneToken}` } })).status, 401);
  assert.equal((await request(LBASE, 'GET', '/api/pairs', { headers: { ...off, authorization: `Bearer ${mac.token}` } })).status, 200, 'the desk\'s own token works there');
  // Another phone's tunnel token, offered in this phone's tunnel: same relay, same host, refused.
  const L = await openPairing();
  const other = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const ot = await connect(other, { code: L.code });
  const od = await ot.pair('billing-svc phone');
  assert.equal(od.t, 'auth_ok');
  ot.close();
  const mine = await connect(phone);
  await mine.send({ t: 'auth', token: od.token });
  assert.equal((await mine.next((h) => h.t === 'auth_ok' || h.t === 'need_passkey')).header.t, 'need_passkey', 'another device\'s token');
  mine.close();
  const theirs = await connect(other);
  assert.equal((await theirs.unlock({ token: od.token })).t, 'auth_ok', '...which is good in its own device\'s tunnel');
  theirs.close();
  await cli('relay', 'revoke', od.device);
});

test('a tunnel refuses headers that claim a network path or another identity, and keeps X-Fleet-Assertion', async () => {
  const t = await connect(phone);
  assert.equal((await t.unlock({ token: phoneToken })).t, 'auth_ok');
  for (const h of ['x-forwarded-for', 'x-fleet-pair', 'x-fleet-on-behalf', 'tailscale-user-login', 'forwarded', 'x-real-ip']) {
    const r = await t.request('GET', '/api/pairs', { headers: { [h]: '127.0.0.1' } });
    assert.equal(r.status, 400, `${h} through the relay`);
  }
  assert.equal((await t.request('GET', '/api/pairs', { headers: { 'x-fleet-assertion': '{}' } })).status, 200, 'x-fleet-assertion is not one of them');
  // The routes a tunnel does not reach, with a good session.
  // /api/phone-pair among them: a phone adding a tailnet device over the relay is out of the pilot.
  //   The words are asserted with the status, because a 400 is also what a bad body gets: without
  // them a route the tunnel had come to reach would pass here on its own complaint. And the status
  // is a 400 because the phone reads a 401 or a 403 as its sign-in being dead, and locks.
  const shut = [['GET', '/api/relay/pair'], ['GET', '/api/connect/apps'], ['GET', '/api/phone-pair'],
    ...['/api/auth/assert', '/api/auth/register', '/api/relay/pair', '/api/relay/join', '/api/phone-pair', '/api/desk-enrol',
        '/api/pair/accept', '/api/connect/check', '/api/connect/revoke', '/api/sms', '/api/voice/ask'].map((p) => ['POST', p])];
  for (const [method, p] of shut) {
    const r = await t.request(method, p, method === 'POST' ? { body: {} } : {});
    assert.equal(r.status, 400, `${method} ${p} through the relay`);
    assert.match(r.json?.text || '', /^not through the relay/, `${method} ${p} says why`);
  }
  assert.equal((await t.request('GET', '/api/pairs')).status, 200, 'the session that asked is still good');
  t.close();
});

test('the QR gate: local trust while no passkey is set up, or a fresh passkey with UV for that purpose — nothing less', async () => {
  const off = { ...browser(), 'x-not-a-browser': '1' };
  const pair = (headers) => request(LBASE, 'POST', '/api/relay/pair', { headers, body: {} });
  mac._base = LBASE;
  // A passkey is set up here (the desk's), so this computer's own client on local trust alone opens
  // no window (fleet-serve windowGate): it names the terminal's way. With one of this computer's
  // passkeys touched for 'relay-pair', it opens, as a device's does.
  const bare = await pair(browser());
  assert.equal(bare.status, 428, 'local trust alone, with a passkey set up here');
  assert.equal(bare.json.why, 'enrolled');
  assert.equal(bare.json.cmd, 'fleet-serve relay pair');
  const r0 = await pair({ ...browser(), 'x-fleet-assertion': JSON.stringify(await mac.signChallenge({ purpose: 'relay-pair' })) });
  assert.equal(r0.status, 200, 'this computer\'s own client, its passkey touched for it');
  assert.match(r0.json.link, new RegExp(`^${CLIENT}/#pair=[A-Z2-7]{26}&v=1&`));
  // The QR as /api/phone-pair gives it, rows of 1 and 0, and it reads back as the link.
  assert.ok(Array.isArray(r0.json.qr) && r0.json.qr.every((row) => /^[01]+$/.test(row) && row.length === r0.json.qr.length), 'a square of 1 and 0');
  assert.equal(decodeQr(r0.json.qr.map((row) => [...row].map((c) => c === '1'))), r0.json.link);
  const tok = { ...off, authorization: `Bearer ${mac.token}` };
  const r1 = await pair(tok);
  assert.equal(r1.status, 428, 'a session token alone');
  assert.equal(r1.json.needs, 'passkey');
  mac._base = LBASE;
  const noUv = await mac.signChallenge({ purpose: 'relay-pair', tamper: { flags: 0x01 } });
  const r2 = await pair({ ...tok, 'x-fleet-assertion': JSON.stringify(noUv) });
  assert.equal(r2.status, 428);
  assert.match(r2.json.text, /user verification/);
  const other = await mac.signChallenge({ purpose: 'open' });
  const r3 = await pair({ ...tok, 'x-fleet-assertion': JSON.stringify(other) });
  assert.equal(r3.status, 400, 'touched for something else: a 400 that asks again');
  assert.equal(r3.json.why, 'purpose');
  assert.match(r3.json.text, /something else/);
  const good = await mac.signChallenge({ purpose: 'relay-pair' });
  const r4 = await pair({ ...tok, 'x-fleet-assertion': JSON.stringify(good) });
  assert.equal(r4.status, 200, 'an enrolled device that has just passed its passkey with UV');
  // A paired machine, signing for the phone it carries: refused.
  const peer = { id: 'p-relay-test-0001', key: 'billing-svc', label: 'billing-svc', url: 'http://127.0.0.1:1', out: 'o'.repeat(43), in: 'i'.repeat(43), created: 0 };
  PEERS.savePeers(PEERS.peersFile(env.GHOSTFLEET_SERVE_CONFIG), { self: 'box', open: null, peers: [{ ...peer, out: peer.in, in: peer.out }] });
  const body = Buffer.from('{}');
  const signed = PEERS.signedHeaders(peer, { method: 'POST', pathq: '/api/relay/pair', body, onBehalf: 'desk' });
  const r5 = await pair({ host: LHOST, ...signed, 'x-fleet-assertion': JSON.stringify(await mac.signChallenge({ purpose: 'relay-pair' })) });
  assert.equal(r5.status, 403, 'a paired machine');
  fs.rmSync(PEERS.peersFile(env.GHOSTFLEET_SERVE_CONFIG), { force: true });
  // Each refusal and each opening is audited.
  const rows = fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.verb === 'relay_pair_open');
  assert.ok(rows.filter((x) => x.result === 'refused').length >= 4);
  assert.ok(rows.some((x) => x.result === 'ran' && x.confirmed === 'passkey:relay-pair' && x.client === mac.clientId));
  assert.ok(rows.some((x) => x.result === 'ran' && x.confirmed === 'passkey:relay-pair' && x.client === '@localhost'));
  assert.ok(!rows.some((x) => x.result === 'ran' && x.confirmed === 'local'), 'none opened on local trust alone');
});

test('a tunnel token outlives a daemon restart as a tunnel token', async () => {
  await stopDaemon();
  await startDaemon('b');
  const t = await connect(phone);
  // The token alone, with no passkey to fall back on: unlock() would ask the passkey next.
  await t.send({ t: 'auth', token: phoneToken });
  assert.equal((await t.next((h) => h.t === 'auth_ok' || h.t === 'need_passkey')).header.t, 'auth_ok', 'restored, and still good in a tunnel');
  t.close();
  const off = { ...browser(), 'x-not-a-browser': '1' };
  assert.equal((await request(LBASE, 'GET', '/api/pairs', { headers: { ...off, authorization: `Bearer ${phoneToken}` } })).status, 401, '...and still not good at localhost');
});

// A token presented by itself, so the answer is about the token and never a passkey given after it.
const presented = async (t, token) => { await t.send({ t: 'auth', token }); return (await t.next((h) => ['auth_ok', 'need_passkey', 'auth_fail'].includes(h.t))).header.t; };
const opensWith = async (who, token) => { const t = await connect(who); const r = await presented(t, token); t.close(); return r; };

test('a lock ends the sign-in it locks, on the disk too, and no other', async () => {
  // Three sign-ins: this phone's, which is locked below; a second one of its own; another phone's.
  const a = await connect(phone), b = await connect(phone);
  const tokA = (await a.unlock()).token, tokB = (await b.unlock()).token;
  const L = await openPairing();
  const other = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const o = await connect(other, { code: L.code });
  const od = await o.pair('toolbox phone'), tokO = od.token;
  assert.ok(tokA && tokB && tokO, 'three sign-ins');

  // Not locks: a token nobody holds, and one another device holds. The tunnel stops carrying its
  // sign-in, and every sign-in is as good as it was.
  assert.equal(await presented(a, 'not-a-token'), 'need_passkey');
  assert.equal(await opensWith(phone, tokA), 'auth_ok', 'a dead token ends nothing');
  assert.equal(await presented(a, tokA), 'auth_ok');
  assert.equal(await presented(a, tokO), 'need_passkey');
  assert.equal(await opensWith(phone, tokA), 'auth_ok', 'another device\'s token ends nothing of this one');
  assert.equal(await opensWith(other, tokO), 'auth_ok', '...nor of its own');

  // A connection that ends is not a lock either, and neither is a new one that presents nothing.
  assert.equal(await opensWith(phone, ''), 'need_passkey');
  assert.equal(await opensWith(phone, tokA), 'auth_ok', 'a new connection comes back with no passkey');

  // The lock, with the same sign-in open in a second tab.
  assert.equal(await presented(a, tokA), 'auth_ok');
  const tab = await connect(phone);
  assert.equal(await presented(tab, tokA), 'auth_ok');
  assert.equal((await tab.request('GET', '/api/pairs')).status, 200);
  assert.equal(await presented(a, ''), 'need_passkey');
  assert.equal((await a.request('GET', '/api/pairs')).status, 401, 'the session that locked');
  assert.equal((await tab.request('GET', '/api/pairs')).status, 401, 'the tab on the same sign-in');
  assert.equal(await opensWith(phone, tokA), 'need_passkey', 'the token after the lock');
  assert.equal(await opensWith(phone, tokB), 'auth_ok', 'the phone\'s other sign-in');
  assert.equal(await opensWith(other, tokO), 'auth_ok', 'the other phone\'s');
  for (const t of [a, b, o, tab]) t.close();

  // Killed, so nothing is written on the way out: what the lock left on the disk is what comes back.
  const gone = new Promise((r) => daemon.once('exit', r));
  daemon.kill('SIGKILL'); await gone; daemon = null;
  await startDaemon('lock');
  assert.equal(await opensWith(phone, tokA), 'need_passkey', 'the token after the lock and a restart');
  assert.equal(await opensWith(phone, tokB), 'auth_ok', 'the phone\'s other sign-in, after the restart');
  assert.equal(await opensWith(other, tokO), 'auth_ok', 'the other phone\'s, after the restart');
  await cli('relay', 'revoke', od.device);
});

test('revoke from the terminal closes the device\'s open session, and its key opens nothing after', async () => {
  const t = await connect(phone);
  assert.equal((await t.unlock({ token: phoneToken })).t, 'auth_ok');
  const r = await cli('relay', 'revoke', device);
  assert.equal(r.code, 0, r.err);
  const bye = await t.next((h) => h.t === 'bye', 5000);
  assert.equal(bye.header.reason, 'revoked');
  const again = await connect(phone);
  assert.equal((await again.next((h) => h.t === 'bye')).header.reason, 'unknown_device');
  const cl = readJson(env.GHOSTFLEET_SERVE_CONFIG).clients.find((x) => x.id === `relay-${device}`);
  assert.equal(cl.revoked, true);
  assert.equal(cl.creds.length, 0);
});

test('rotate --identity drops every device; leave takes the machine off the relay', async () => {
  const L = await openPairing();
  const p = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const t = await connect(p, { code: L.code });
  assert.equal((await t.pair('before the rotate')).t, 'auth_ok');
  t.close();
  const oldPin = L.pin, before = status().since;
  assert.equal((await cli('relay', 'rotate', '--identity')).code, 0);
  assert.equal(relayJson().devices.length, 0);
  assert.notEqual(relayJson().identity, oldPin);
  await until('the link to come back with the new identity', () => linkUp((s) => s.since > before));
  // The old pin now meets a machine that does not hold it.
  await assert.rejects(p.connect({ relayUrl: router.url, machine, pin: oldPin }), (e) => e.code === 'key_mismatch' || e.code === 'no_answer');
  assert.equal((await cli('relay', 'rotate')).code, 0, 'a new link key, enrolled over a control link');
  const lv = await cli('relay', 'leave');
  assert.equal(lv.code, 0, lv.err);
  assert.equal(relayJson(), null);
  await until('the link to stop', () => { const s = status(); return s === null || s.state === 'stopped'; });
});

test('one link at a time, however long the machine takes to read its key', async () => {
  // The daemon looks at relay.json on a timer, and waits for its key before it starts a link. That
  // wait is held open here (hold-key-import.mjs), so many of those looks fall inside it.
  const gate = path.join(D, 'hold-key'), hold = (how) => fs.writeFileSync(gate, how), release = () => fs.rmSync(gate);
  const said = (re) => (fs.readFileSync(daemonLog, 'utf8').match(re) || []).length;
  const waited = () => { try { return fs.readFileSync(`${gate}.seen`, 'utf8').split('\n').length - 1; } catch { return 0; } };
  const rotate = async () => { const { since } = status(); assert.equal((await cli('relay', 'rotate', '--identity')).code, 0); return since; };
  await stopDaemon();
  assert.equal((await cli('relay', 'join', router.url, 'invite-for-the-test', '--client', CLIENT)).code, 0);
  const id = relayJson().machine;
  await startDaemon('hold', { node: ['--import', HOLD], more: { HOLD_KEY_IMPORT: gate, GHOSTFLEET_RELAY_POLL_MS: '50' } });

  hold('hold');
  let since = await rotate();
  await until('the daemon to be waiting for its key', () => waited() > 0);
  await new Promise((r) => setTimeout(r, 1000));                 // twenty more looks at relay.json
  assert.equal(waited(), 1, 'runs waiting to start a link');
  release();
  await until('the link after a long wait', () => linkUp((s) => s.since > since));

  // A run that throws does not shut out the ones after it.
  hold('fail');
  const n = waited();
  since = await rotate();
  await until('a second try after one that threw', () => waited() >= n + 2);
  release();
  await until('the link after a run that threw', () => linkUp((s) => s.since > since));

  // A leave that lands while a run waits is acted on by the next one.
  hold('hold');
  const m = waited();
  await rotate();
  await until('the daemon to be waiting again', () => waited() > m);
  assert.equal((await cli('relay', 'leave')).code, 0);
  release();
  await until('the leave to be acted on', () => said(/left the relay — link stopped/g) === 1);
  assert.equal(router.machines.has(id), false, 'and the relay holds no link for it');

  // The first link, and one for each of the two changes that wanted another.
  assert.equal(said(/relay: connected to/g), 3, 'links the daemon opened');
  assert.equal(said(/another connection took this machine's place/g), 0, 'links that put each other out');
});
