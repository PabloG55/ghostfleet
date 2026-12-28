// A space on the relay, asked for through its gate (space/relay.mjs): the real gate in front of
// the real fleet-serve, on the real relay (ee/relay), with the suite's phone pairing through it.
// Nothing here is a stand-in for the part under test, because each piece alone was already green
// while the way between them was refused: fleet-serve's HTTP route gives a link to local trust
// only until the first passkey, so a rig that pairs one phone passes on code that can never let a
// person with a lost phone back in. The second phone is the row that says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGate } from '../space/gate.mjs';
import { createRelay } from '../space/relay.mjs';
import { startRelay } from '../../relay/server.mjs';
import { run as admin } from '../../relay/admin.mjs';
import { TestPhone } from '../../../test/helpers/relay-phone.mjs';
import { request } from '../../../test/helpers/serve-client.mjs';
import { stopChild, stillRunning } from '../../../test/helpers/serve-up.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SERVE = path.join(ROOT, 'bin/fleet-serve.mjs');
const CLIENT_HOST = 'relay-client.example', CLIENT = `https://${CLIENT_HOST}`;
const TOKEN = 'c'.repeat(64);

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-relay-'));
const HOME = path.join(D, 'home'), CONFIG = path.join(D, 'serve.json');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(path.join(D, 'bin'));
fs.writeFileSync(path.join(D, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { ...process.env, HOME, GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit.jsonl'),
  CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150', SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100',
  PATH: `${path.join(D, 'bin')}${path.delimiter}${process.env.PATH}` };
for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_GHOSTS_HOME', 'CLAUDE_CONFIG_DIR', 'TMUX', 'TMUX_PANE']) delete env[k];

const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

let relay, daemon, srv, base, joinCode;
const said = [];                       // everything the gate answered, for the secrets row
const printed = [];                    // and everything it printed: a container's stdout is its log
for (const k of ['log', 'error', 'warn', 'info']) { const was = console[k]; console[k] = (...a) => { printed.push(a.map(String).join(' ')); was(...a); }; }
const gate = async (method, p, body, token = TOKEN) => {
  const r = await fetch(base + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  said.push(text);
  return { status: r.status, json: JSON.parse(text) };
};
const invite = (label) => {
  const out = [];
  admin(['--data', path.join(D, 'relay-data'), 'invite', '--label', label, '--url', relay.url, '--client', CLIENT], { env: {}, out: (s) => out.push(s) });
  return out.map((l) => l.trim()).find((l) => /^eyJ[A-Za-z0-9_-]{100,}$/.test(l));
};
const pairPhone = async (link, name) => {
  const L = TestPhone.parseLink(link);
  const phone = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const tun = await phone.connect({ relayUrl: relay.url, machine: L.machine, pin: L.pin, code: L.code });
  return { L, phone, tun, done: await tun.pair(name) };
};

test.before(async () => {
  relay = await startRelay({ data: path.join(D, 'relay-data'), port: 0, limits: { dbPoll: 50 } });
  joinCode = invite('acme-api');
  assert.ok(joinCode, 'relay-admin printed a join code');
  const port = await freePort();
  execFileSync(process.execPath, [SERVE, 'init', '--bind', '127.0.0.1', '--port', String(port)], { env, stdio: 'ignore' });
  const log = fs.openSync(path.join(D, 'serve.log'), 'w');
  daemon = spawn(process.execPath, [SERVE], { env, stdio: ['ignore', log, log] });
  await until('the daemon', async () => {
    stillRunning(daemon, path.join(D, 'serve.log'));
    return (await request(`http://127.0.0.1:${port}`, 'GET', '/healthz').catch(() => ({ status: 0 }))).status === 200;
  });
  const g = createGate({ token: TOKEN, upstreamPort: () => port, relay: createRelay({ home: HOME, env, serve: SERVE, config: CONFIG }) });
  srv = http.createServer((req, res) => g.handle(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(async () => {
  srv?.close();
  if (daemon) await stopChild(daemon);
  await relay?.close();
  fs.rmSync(D, { recursive: true, force: true });
});

let first;
test('before it joins: not joined, no link to be had, and a code that is not one is refused in a word', async () => {
  assert.deepEqual((await gate('GET', '/gate/relay')).json, { joined: false, machine: null, up: false, phones: [] });
  assert.deepEqual(await gate('POST', '/gate/relay/pair', { name: 'Ana' }), { status: 409, json: { ok: false, why: 'not-joined' } });
  for (const code of ['', undefined, 'no', '--force', `${'x'.repeat(40)} y`, 'x'.repeat(40)])
    assert.deepEqual(await gate('POST', '/gate/relay/join', { code }), { status: 400, json: { ok: false, why: 'code' } }, String(code));
  assert.equal((await gate('GET', '/gate/relay')).json.joined, false);
});

test('without the gate token none of it answers', async () => {
  for (const [m, p] of [['GET', '/gate/relay'], ['POST', '/gate/relay/join'], ['POST', '/gate/relay/pair'], ['POST', '/gate/relay/revoke']])
    assert.equal((await gate(m, p, m === 'POST' ? {} : undefined, 'd'.repeat(64))).status, 401, p);
  for (const p of ['/gate/relay/leave', '/gate/relay/rotate', '/gate/relay/'])
    assert.equal((await gate('POST', p, { id: 'x' })).status, 404, `${p} is not a step the gate has`);
});

test('it joins once, a second join is the same answer, and `up` follows the link', async () => {
  const j = await gate('POST', '/gate/relay/join', { code: joinCode });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  assert.equal(j.json.joined, true);
  assert.deepEqual((await gate('POST', '/gate/relay/join', { code: joinCode })).json, j.json);
  await until('the link', async () => (await gate('GET', '/gate/relay')).json.up);
  const s = (await gate('GET', '/gate/relay')).json;
  assert.deepEqual(s, { joined: true, machine: j.json.machine, up: true, phones: [] });
});

test('a link pairs a phone, which then reaches the space through the relay', async () => {
  const t0 = Math.floor(Date.now() / 1000);
  const dead = (await gate('POST', '/gate/relay/pair', { name: 'Ana' })).json;
  const p = (await gate('POST', '/gate/relay/pair', { name: 'Ana' })).json;
  assert.deepEqual(Object.keys(p).sort(), ['expires_at', 'link']);
  assert.ok(p.expires_at - t0 >= 290 && p.expires_at - t0 <= 310, `five minutes, in seconds: ${p.expires_at - t0}`);
  await assert.rejects(pairPhone(dead.link, 'late'), /./, 'the link before it has ended');
  const L = TestPhone.parseLink(p.link);
  const phone = await TestPhone.create({ rpId: CLIENT_HOST, origin: CLIENT });
  const tun = await phone.connect({ relayUrl: relay.url, machine: L.machine, pin: L.pin, code: L.code });
  const offer = await tun.offer('first phone');
  const half = (await gate('GET', '/gate/relay')).json.phones;
  assert.deepEqual(half.map((x) => [x.name, x.paired]), [['first phone', false]], 'the code is used and the passkey is not there yet');
  assert.equal((await tun.register(offer.challenge)).t, 'auth_ok');
  first = { L, phone, id: half[0].id };
  assert.deepEqual((await gate('GET', '/gate/relay')).json.phones, [{ id: first.id, name: 'first phone', paired: true }]);
  assert.equal((await tun.request('GET', '/api/ghosts')).status, 200, 'the phone reads the space\'s ghosts');
  tun.close();
});

test('with a passkey already there, a second phone still gets a link, and the lost one is put out', async () => {
  const p = await gate('POST', '/gate/relay/pair', { name: 'Ana' });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  const b = await pairPhone(p.json.link, 'second phone');
  assert.equal(b.done.t, 'auth_ok', JSON.stringify(b.done));
  assert.deepEqual((await gate('GET', '/gate/relay')).json.phones.map((x) => x.name).sort(), ['first phone', 'second phone']);
  assert.deepEqual(await gate('POST', '/gate/relay/revoke', { id: first.id }), { status: 200, json: { ok: true } });
  assert.deepEqual((await gate('GET', '/gate/relay')).json.phones.map((x) => x.name), ['second phone']);
  await assert.rejects(async () => {
    const t = await first.phone.connect({ relayUrl: relay.url, machine: first.L.machine, pin: first.L.pin });
    const u = await t.unlock({}); if (u.t !== 'auth_ok') throw new Error(u.t);
  }, /./, 'the lost phone is out');
  assert.equal((await b.tun.request('GET', '/api/ghosts')).status, 200, 'and the new one is not');
  assert.deepEqual((await gate('POST', '/gate/relay/revoke', { id: first.id })).json, { ok: true }, 'twice is the same answer');
  assert.equal((await gate('POST', '/gate/relay/revoke', { id: '../x' })).status, 400);
  b.tun.close();
});

test('a spent invite and a relay that is not there are two different words', async () => {
  const home2 = path.join(D, 'home2'); fs.mkdirSync(home2);
  const cfg2 = path.join(D, 'two', 'serve.json'); fs.mkdirSync(path.dirname(cfg2));
  const env2 = { ...env, HOME: home2, GHOSTFLEET_SERVE_AUDIT: path.join(D, 'audit2.jsonl') };
  const r2 = createRelay({ home: home2, env: env2, serve: SERVE, config: cfg2 });
  await assert.rejects(r2.join(joinCode), (e) => e.why === 'used' && e.status === 409);
  const away = Buffer.from(JSON.stringify({ v: 1, r: `http://127.0.0.1:${await freePort()}`, i: 'i'.repeat(32), c: CLIENT })).toString('base64url');
  await assert.rejects(r2.join(away), (e) => e.why === 'relay' && e.status === 502 && !e.message.includes(away));
});

test('no link and no join code is in a log, an audit row or an answer that was not asked for it', async () => {
  const p = (await gate('POST', '/gate/relay/pair', { name: 'Ana' })).json;
  const code = TestPhone.parseLink(p.link).code;
  assert.ok(code.length >= 20);
  for (const f of ['serve.log', 'audit.jsonl']) {
    const text = fs.readFileSync(path.join(D, f), 'utf8');
    assert.ok(text.length > 50, `${f} is not empty, so it could have held one`);
    assert.equal(text.includes(code), false, `${f} holds a pairing code`);
    assert.equal(text.includes(joinCode), false, `${f} holds the join code`);
  }
  assert.equal(said.some((t) => t.includes(joinCode)), false, 'an answer repeated the join code');
  assert.equal(said.filter((t) => t.includes(code)).length, 1, 'the link is in the one answer that gave it');
  assert.equal(printed.some((t) => t.includes(code) || t.includes(joinCode)), false, 'the gate printed a secret');
});

// Last: it stops the daemon. The status file it wrote stays, still saying "up".
test('`up` is false once fleet-serve is gone, whatever its last word was', async () => {
  assert.equal((await gate('GET', '/gate/relay')).json.up, true);
  const last = JSON.parse(fs.readFileSync(path.join(D, 'relay', 'status.json'), 'utf8'));
  await stopChild(daemon);
  fs.writeFileSync(path.join(D, 'relay', 'status.json'), JSON.stringify(last));
  assert.equal(last.state, 'up');
  const s = (await gate('GET', '/gate/relay')).json;
  assert.deepEqual([s.joined, s.up], [true, false]);
});
