// ee/relay/test/itself.test.mjs — a computer that joins the relay by itself, with the real relay, the real
// fleet-serve and the test phone (docs/relay.md §5.1, "Without an invite").
//
// What the relay decides about a stranger is server.test.mjs's. Here it is what this computer does: when it
// joins and when it does not, what it does once its place was given away, and that a phone finds it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../server.mjs';
import { run as admin } from '../admin.mjs';
import * as S from '../store.mjs';
import * as P from '../../../lib/relay/protocol.mjs';
import { wsAccept, wsConnect, inbox } from '../../../lib/relay/ws.mjs';
import { signIn } from '../../../lib/relay/machine.mjs';
import { TestPhone } from '../../../test/helpers/relay-phone.mjs';
import { request, Authenticator } from '../../../test/helpers/serve-client.mjs';
import { stopChild, stillRunning } from '../../../test/helpers/serve-up.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SERVE = path.join(ROOT, 'bin/fleet-serve.mjs');
const CLIENT_HOST = 'relay-client.example', CLIENT = `https://${CLIENT_HOST}`;
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-self-'));
fs.mkdirSync(path.join(D, 'bin'), { recursive: true });
fs.writeFileSync(path.join(D, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { ...process.env, HOME: path.join(D, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(D, 'serve.json'),
  GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '100',
  GHOSTFLEET_RELAY_LIMITS: '{"backoffMin":100,"backoffMax":300}', SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100',
  PATH: `${path.join(D, 'bin')}${path.delimiter}${process.env.PATH}` };
for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete env[k];
fs.mkdirSync(env.HOME, { recursive: true });
const DATA = path.join(D, 'relay-data'), RJ = path.join(D, 'relay', 'relay.json'), CONF = env.GHOSTFLEET_SERVE_CONFIG;

const cli = (...args) => new Promise((res) => execFile(process.execPath, [SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (what, fn, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const relayAdmin = (...a) => admin(['--data', DATA, ...a], { env: {}, out: () => {} });
const conf = (more) => fs.writeFileSync(CONF, JSON.stringify({ ...readJson(CONF), ...more }, null, 2));
const up = (id) => until('the link', () => relay.live.has(id) && readJson(path.join(D, 'relay', 'status.json'))?.state === 'up');
const serveLog = () => fs.readFileSync(path.join(D, 'serve.log'), 'utf8');

let relay, daemon, PORT, LBASE;
const local = () => ({ host: `localhost:${PORT}`, origin: `http://localhost:${PORT}`, 'user-agent': 'Mozilla/5.0', accept: '*/*', 'sec-fetch-site': 'same-origin' });
const state = async () => (await request(LBASE, 'GET', '/api/relay/pair', { headers: local() })).json;
const pair = (body = {}, headers = {}) => request(LBASE, 'POST', '/api/relay/pair', { headers: { ...local(), ...headers }, body });
test.before(async () => {
  relay = await startRelay({ data: DATA, port: 0, limits: { dbPoll: 50, selfSweep: 100, addrPerMin: 10000, selfPerNet: 99 } });   // or the last rows are refused for the day's three
  PORT = await freePort(); LBASE = `http://127.0.0.1:${PORT}`;
  assert.equal((await cli('init', '--bind', '127.0.0.1', '--port', String(PORT))).code, 0);
  conf({ relay_client_origins: [CLIENT], rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 } });
  const log = fs.openSync(path.join(D, 'serve.log'), 'w');
  daemon = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', log, log] });
  await until('the daemon', async () => { stillRunning(daemon, path.join(D, 'serve.log')); return (await request(LBASE, 'GET', '/healthz').catch(() => ({ status: 0 }))).status === 200; }, 15000);
});
test.after(async () => {
  if (daemon) await stopChild(daemon);
  await relay?.close();
  fs.rmSync(D, { recursive: true, force: true });
});

test('with the switch off, nothing joins: not the app that asks for it, not the terminal, and the relay hears of nobody', async () => {
  relayAdmin('signup', 'open');
  conf({ relay_self: false });
  assert.deepEqual(Object.keys(await state()).sort(), ['joined', 'name', 'ok', 'tailnet', 'used', 'window']);
  const r = await pair({ join: true });
  assert.equal(r.status, 409);
  assert.match(r.json.text, /has not joined a relay/);
  const t = await cli('relay', 'pair');
  assert.equal(t.code, 1);
  assert.match(t.err, /has not joined a relay/);
  assert.equal(fs.existsSync(RJ), false);
  assert.equal(S.byThemselves(S.readDb(DATA)).length, 0);
  assert.ok(!fs.existsSync(path.join(D, 'relay', 'link.key')), 'not even a key was made for one');
});

test('in a person\'s space the switch does nothing: its Team server puts it on the relay, by an invite', async () => {
  conf({ relay_self: relay.url });
  const t = await new Promise((res) => execFile(process.execPath, [SERVE, 'relay', 'pair'], { env: { ...env, GHOSTFLEET_SPACE: '1' }, encoding: 'utf8', timeout: 20000 },
    (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, err: stderr })));
  assert.equal(t.code, 1);
  assert.match(t.err, /has not joined a relay/);
  assert.equal(fs.existsSync(RJ), false);
  assert.equal(S.byThemselves(S.readDb(DATA)).length, 0);
});

test('with it on, asking for a QR alone still joins nothing; the tap that asks for both joins once, and says no name', async () => {
  conf({ relay_self: relay.url });
  assert.equal((await state()).self, true);
  assert.equal((await pair()).status, 409, 'a page that does not know the switch gets what it always got');
  assert.equal(fs.existsSync(RJ), false);
  // Two taps at once are one join.
  const [a, b] = await Promise.all([pair({ join: true }), pair({ join: true })]);
  assert.ok([a, b].some((x) => x.status === 200) && [a, b].every((x) => x.status === 200 || x.json.why === 'busy'), JSON.stringify([a.json, b.json]).slice(0, 300));
  const mine = readJson(RJ), theirs = S.byThemselves(S.readDb(DATA));
  assert.equal(theirs.length, 1);
  assert.equal(theirs[0][0], mine.machine);
  assert.equal(mine.self, true);
  assert.equal(mine.client_origin, CLIENT, 'a relay of its own goes with the page it lists, for the official one cannot reach it');
  assert.equal(theirs[0][1].label, '');
  const s = await state();
  assert.deepEqual([s.joined, s.self], [true, true]);
  await up(mine.machine);
});

// Asked of what leaves this computer: the relay keeps no name because it drops one, which says nothing of who sent it.
test('what it sends to join is its key and a signature, and nothing about the computer', async () => {
  let said = null, asked = null;
  const srv = http.createServer().on('upgrade', (req, sock, head) => {
    asked = req; const ws = wsAccept(req, sock, head);
    ws.on('message', (m) => { said = JSON.parse(m); ws.send(JSON.stringify({ t: 'ok', machine: 'x'.repeat(22) })); });
    ws.send(JSON.stringify({ t: 'challenge', challenge: crypto.randomBytes(32).toString('base64url') }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const s = await signIn({ url: `http://127.0.0.1:${srv.address().port}/relay`, kind: 'signup', linkKey: crypto.generateKeyPairSync('ed25519').privateKey });
  s.ws.terminate(); srv.close();
  assert.deepEqual(Object.keys(said).sort(), ['link_pub', 'sig', 't', 'v']);
  assert.deepEqual(Object.keys(asked.headers).filter((h) => !['host', 'connection', 'upgrade', 'sec-websocket-key', 'sec-websocket-version'].includes(h)), []);
  assert.equal(asked.url, '/relay/v1/machine');
});

const phones = {};
test('a stranger who has read its id is no phone of its; the phone that pairs is, and the place is kept', async () => {
  const id = readJson(RJ).machine;
  const ws = await wsConnect(P.endpoint(relay.url, 'phone'), { maxMessage: P.MAX_NOISE });
  const box = inbox(ws);
  ws.send(JSON.stringify({ v: 1, machine: id }));
  assert.equal(JSON.parse((await box.next(3000)).m).t, 'ok');
  ws.send(Buffer.alloc(120, 7));
  await new Promise((r) => { ws.once('close', r); setTimeout(r, 3000).unref(); });
  assert.equal(S.readDb(DATA).machines[id].phone, undefined);
  const L = TestPhone.parseLink((await pair({ join: true })).json.link);
  phones.pin = L.pin; phones.p = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const t = await phones.p.connect({ relayUrl: relay.url, machine: id, pin: L.pin, code: L.code });
  const done = await t.pair('test phone');
  assert.equal(done.t, 'auth_ok');
  phones.token = done.token;
  t.close();
  await until('the relay to write it', () => S.readDb(DATA).machines[id].phone);
});

test('let go with a phone on it: it is back as itself, without a tap, and the phone gets in as before', async () => {
  const id = readJson(RJ).machine, link = relay.live.get(id);
  relayAdmin('signup', 'clear', '--all');
  await until('it to be on the list again', () => S.readDb(DATA).machines[id]);
  await until('a new line', () => relay.live.get(id) && relay.live.get(id) !== link);
  const t = await phones.p.connect({ relayUrl: relay.url, machine: id, pin: phones.pin });
  assert.equal((await t.unlock({ token: phones.token })).t, 'auth_ok');
  t.close();
  assert.equal(S.byThemselves(S.readDb(DATA)).length, 1);
});

test('let go with no phone and no QR up: it is on no relay, dials nobody, and the next tap joins again as itself', async () => {
  const id = readJson(RJ).machine;
  for (const d of readJson(RJ).devices) assert.equal((await cli('relay', 'revoke', d.id)).code, 0);
  const r = readJson(RJ); r.pair = null; fs.writeFileSync(RJ, JSON.stringify(r));
  relayAdmin('signup', 'clear', '--all');
  await until('it to be off the relay', () => !fs.existsSync(RJ));
  await until('its line to end', () => ['stopped'].includes(readJson(path.join(D, 'relay', 'status.json'))?.state));
  assert.match(serveLog(), /no phone uses this computer/);
  const before = S.stampOf(S.files(DATA).db);
  await new Promise((res) => setTimeout(res, 1000));
  assert.equal(S.stampOf(S.files(DATA).db), before);
  assert.equal(S.byThemselves(S.readDb(DATA)).length, 0, 'it did not join by itself when nobody asked');
  const t = await cli('relay', 'pair');
  assert.equal(t.code, 0, t.err);
  assert.match(t.out, /^joined /);
  assert.equal(readJson(RJ).machine, id, 'the same key, the same id');
  await up(id);
});

test('a relay with no room: the app and the terminal say so, and nothing is left behind here', async () => {
  assert.equal((await cli('relay', 'leave')).code, 0);
  relayAdmin('signup', 'close');
  await until('the relay to read it', () => !relay.db.signup?.open);
  const r = await pair({ join: true });
  assert.deepEqual([r.status, r.json.why], [409, 'no_room']);
  const t = await cli('relay', 'pair');
  assert.equal(t.code, 1);
  assert.match(t.err, /takes no new computers right now: try tomorrow/);
  assert.equal(fs.existsSync(RJ), false);
  relayAdmin('signup', 'open');
  await until('it to open', () => relay.db.signup?.open);
});

test('once a passkey is set up, a session alone joins nothing: the same touch that shows the QR is asked for first', async () => {
  const mac = new Authenticator({ rpId: 'localhost', origin: `http://localhost:${PORT}`, host: `localhost:${PORT}` });
  const code = ((await cli('enroll', 'desk')).out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
  const en = await mac.enroll(LBASE, code);
  assert.equal(en.status, 200);
  for (const h of [{}, { authorization: `Bearer ${en.json.token}` }]) {
    const r = await pair({ join: true }, h);
    assert.ok(r.status === 428 || r.status === 403, `${r.status} ${JSON.stringify(r.json)}`);
  }
  assert.equal(fs.existsSync(RJ), false);
  assert.equal(S.byThemselves(S.readDb(DATA)).length, 0);
});
