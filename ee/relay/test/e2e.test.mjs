// ee/relay/test/e2e.test.mjs — the real relay between a real fleet-serve and the test phone
// (docs/relay.md §15: "a marker string sent through the tunnel appears in no relay log line and
// in none of the relay's files").
//
// Every piece is the one that ships: relay-admin makes the invite and its join code, the app's
// Connect a phone spends the code (POST /api/relay/join, on local trust), the daemon keeps the link, `fleet-serve relay pair` opens the window, and the node
// phone (test/helpers/relay-phone.mjs) pairs, makes its passkey and signs in through
// ee/relay/server.mjs exactly as it does through the suite's dumb router. Then a marker crosses
// in a request's path, headers and body, and the relay's whole directory is read for it in four
// spellings. The rows before it, which pair and get a 200, are what keep "the marker is nowhere"
// from passing on a relay that carried nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../server.mjs';
import { run as admin } from '../admin.mjs';
import * as S from '../store.mjs';
import { TestPhone } from '../../../test/helpers/relay-phone.mjs';
import { request } from '../../../test/helpers/serve-client.mjs';
import { stopChild, stillRunning } from '../../../test/helpers/serve-up.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SERVE = path.join(ROOT, 'bin/fleet-serve.mjs');
const CLIENT_HOST = 'relay-client.example';
const CLIENT = `https://${CLIENT_HOST}`;

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-e2e-'));
const env = (() => {
  const e = { ...process.env, HOME: path.join(D, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(D, 'serve.json'),
    GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
    SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100', PATH: `${path.join(D, 'bin')}${path.delimiter}${process.env.PATH}` };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete e[k];
  return e;
})();
fs.mkdirSync(env.HOME, { recursive: true });
// The daemon asks `tailscale serve status` when it starts and when a phone's address is asked for.
// A stand-in with no answer keeps it off whatever tailscale this computer has: that one belongs to
// the person running the test, and what it says is not the test's to depend on either.
fs.mkdirSync(path.join(D, 'bin'), { recursive: true });
fs.writeFileSync(path.join(D, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const MACHINE_DIR = path.join(D, 'relay');
const RELAY_DATA = path.join(D, 'relay-data');

const cli = (...args) => new Promise((res) => execFile(process.execPath, [SERVE, ...args], { env, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (what, fn, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const logLines = () => {
  const d = S.files(RELAY_DATA).logs;
  return fs.readdirSync(d).flatMap((f) => fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
};

let relay, daemon, machine, joinCode, PORT;
// This computer's own app, exactly: the shape local trust is given to.
const local = () => ({ host: `localhost:${PORT}`, origin: `http://localhost:${PORT}`, 'user-agent': 'Mozilla/5.0', accept: '*/*', 'sec-fetch-site': 'same-origin' });
test.before(async () => {
  relay = await startRelay({ data: RELAY_DATA, port: 0, limits: { dbPoll: 50 } });
  const out = [];
  admin(['--data', RELAY_DATA, 'invite', '--label', 'acme-api', '--url', relay.url, '--client', CLIENT], { env: {}, out: (s) => out.push(s) });
  joinCode = out.map((l) => l.trim()).find((l) => /^eyJ[A-Za-z0-9_-]{100,}$/.test(l));
  assert.ok(joinCode, `relay-admin printed a join code:\n${out.join('\n')}`);
  PORT = await freePort();
  assert.equal((await cli('init', '--bind', '127.0.0.1', '--port', String(PORT))).code, 0);
  // The test's page is not the official one, so this machine lists it, as an owner who serves their
  // own does (docs/relay.md §9): the app's join below is refused without it.
  const conf = readJson(env.GHOSTFLEET_SERVE_CONFIG);
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify({ ...conf, relay_client_origins: [CLIENT] }, null, 2));
  const log = fs.openSync(path.join(D, 'serve.log'), 'w');
  daemon = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', log, log] });
  // Ends as soon as the daemon has exited, with what it said (test/helpers/serve-up.mjs says why).
  await until('the daemon', async () => {
    stillRunning(daemon, path.join(D, 'serve.log'));
    return (await request(`http://127.0.0.1:${PORT}`, 'GET', '/healthz').catch(() => ({ status: 0 }))).status === 200;
  }, 15000);
  // Pasted into Connect a phone: the app sends the code as it was given, and nothing else.
  const j = await request(`http://127.0.0.1:${PORT}`, 'POST', '/api/relay/join', { headers: local(), body: { code: `${joinCode}\n` } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  assert.equal(j.json.name, 'acme-api', 'the label the invite was made with');
  machine = readJson(path.join(MACHINE_DIR, 'relay.json')).machine;
  assert.equal(j.json.machine, machine);
  await until('the link to the real relay', () => readJson(path.join(MACHINE_DIR, 'status.json'))?.state === 'up' && relay.live.has(machine));
});
test.after(async () => {
  if (daemon) await stopChild(daemon);      // at once for a daemon that has already exited
  await relay?.close();
  fs.rmSync(D, { recursive: true, force: true });
});

test('a join code is good once: a second machine pasting it is told to ask for a new one, and this one is told it has joined', async () => {
  const D2 = path.join(D, 'second');
  fs.mkdirSync(path.join(D2, 'home'), { recursive: true });
  const env2 = { ...env, HOME: path.join(D2, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(D2, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(D2, 'audit.jsonl') };
  const r = await new Promise((res) => execFile(process.execPath, [SERVE, 'relay', 'join', joinCode], { env: env2, encoding: 'utf8', timeout: 20000 },
    (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
  assert.notEqual(r.code, 0);
  assert.match(r.err, /refused that invite.*ask for a new one/, 'the relay\'s no, said as a used code');
  assert.equal(readJson(path.join(D2, 'relay', 'relay.json')), null, 'and it did not join');
  const again = await request(`http://127.0.0.1:${PORT}`, 'POST', '/api/relay/join', { headers: local(), body: { code: joinCode } });
  assert.equal(again.status, 409);
  assert.equal(again.json.why, 'joined');
  const rows = fs.readFileSync(env.GHOSTFLEET_SERVE_AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.verb === 'relay_join');
  assert.ok(rows.some((x) => x.result === 'ran' && x.confirmed === 'local' && x.subject === machine), 'the join from the app is audited');
});

test('through the real relay: join by invite, pair, sign in; and a marker that crossed is in none of the relay\'s files', async () => {
  // The join enrolled exactly what the machine holds: its link key's public half, under the
  // invite's label, and the invite is spent.
  const db = S.readDb(RELAY_DATA);
  assert.equal(db.machines[machine].label, 'acme-api');
  assert.ok(db.invites[0].used);
  // Pair, exactly as the bootstrap will.
  const p = await cli('relay', 'pair', '--name', 'acme-api');
  assert.equal(p.code, 0, p.err);
  const L = TestPhone.parseLink(p.out.match(/https:\/\/\S+#\S+/)[0]);
  assert.equal(L.machine, machine);
  const phone = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const tun = await phone.connect({ relayUrl: relay.url, machine, pin: L.pin, code: L.code });
  const done = await tun.pair('test phone');
  assert.equal(done.t, 'auth_ok', JSON.stringify(done));
  const ok = await tun.request('GET', '/api/pairs');
  assert.equal(ok.status, 200, 'a signed-in request crossed the real relay');
  // The marker, in every place a request has.
  const MARK = `marker-${crypto.randomBytes(8).toString('hex')}`;
  const r = await tun.request('POST', `/api/${MARK}?q=${MARK}`, { headers: { 'content-type': 'application/json', 'x-note': MARK }, body: { note: MARK, pad: MARK.repeat(50) } });
  assert.ok(r.status >= 400, 'an unknown route, answered by the machine');
  tun.close();
  await until('the relay to log the stream', () => logLines().some((l) => l.ev === 'stream' && l.machine === machine && l.up > 0));
  // A second session after the first closed: a fresh handshake, signed in by token, no passkey.
  const t2 = await phone.connect({ relayUrl: relay.url, machine, pin: L.pin });
  const u = await t2.unlock({ token: done.token });
  assert.equal(u.t, 'auth_ok');
  t2.close();
  await until('both streams in the log', () => logLines().filter((l) => l.ev === 'stream' && l.machine === machine).length >= 2);
  await relay.close();
  const files = fs.readdirSync(RELAY_DATA, { recursive: true }).map((f) => path.join(RELAY_DATA, f)).filter((f) => fs.statSync(f).isFile());
  assert.ok(files.length >= 2, 'the relay wrote its files');
  const b = Buffer.from(MARK);
  for (const f of files) {
    const body = fs.readFileSync(f);
    for (const sp of [b, Buffer.from(b.toString('base64')), Buffer.from(b.toString('hex')), Buffer.from(b.toString('base64url'))])
      assert.ok(!body.includes(sp), `${path.relative(RELAY_DATA, f)} holds the marker`);
  }
  // And what the relay does keep is the metadata §10 lists, nothing more.
  const evs = new Set(logLines().map((l) => l.ev));
  for (const e of ['join', 'link_up', 'stream']) assert.ok(evs.has(e), `no ${e} line`);
  const daemonSays = fs.readFileSync(path.join(D, 'serve.log'), 'utf8');
  assert.ok(!daemonSays.includes('took this machine\'s place'), 'the link was never replaced');
});
