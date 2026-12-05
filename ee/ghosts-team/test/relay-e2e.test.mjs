// The relay end to end: the REAL Team server (index.mjs, spaces mode, real mode) with the REAL
// spaces.mjs, signing people in with a software passkey, against a provisioner that speaks the
// real socket protocol and one gate per space that answers only to its own token. The rows in
// spaces.test.mjs hold the relay on its own; these hold that the server hands it the signed-in
// person and nothing else, and that leaving closes the way in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spacesServer } from '../../team/test/helpers/spaces-rig.mjs';

const listen = (srv, ...a) => new Promise((r) => srv.listen(...a, r));

// One gate per space: it answers only to the token its provisioner gave it, and says whose it is.
async function fakeGate(id, gateToken, seen) {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ space: id, method: req.method, url: req.url, auth: req.headers.authorization, cookie: req.headers.cookie, body });
      const out = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${gateToken}`) return out(401, { ok: false });
      if (req.url === '/gate/usage') return out(200, { days: {}, lastTurnAt: 0 });
      out(200, { ok: true, space: id, url: req.url, ghosts: [{ slug: `${id}-ghost` }] });
    });
  });
  await listen(srv, 0, '127.0.0.1');
  return srv;
}

// The provisioner's socket protocol (provisioner/client.mjs): a verb and an id, a bearer token.
async function fakeProvisioner(t) {
  // A unix socket path has a length limit (104 bytes on macOS); keep it short.
  const dir = fs.mkdtempSync(path.join(os.tmpdir().length < 60 ? os.tmpdir() : '/tmp', 'gfr-'));
  const socket = path.join(dir, 'p.sock'), tokenFile = path.join(dir, 'p.token');
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  const spaces = new Map(), calls = [], seen = [];
  let uid = 20001;
  const view = (id, s) => ({ id, state: s.state, uid: s.uid, gateToken: s.gateToken, archivedAt: s.archivedAt,
    address: s.state === 'running' ? `127.0.0.1:${s.gate.address().port}` : null });
  const srv = http.createServer(async (req, res) => {
    const out = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${token}`) return out(401, { ok: false, text: 'no token' });
    const m = /^\/v1\/spaces(?:\/([a-z0-9-]{1,32})(?:\/(create|start|stop|archive|delete))?)?$/.exec(req.url);
    if (!m) return out(404, { ok: false, text: 'no such route' });
    const [, id, verb] = m;
    calls.push([verb || (id ? 'status' : 'list'), id || null]);
    if (!id) return out(200, { spaces: [...spaces].map(([i, s]) => ({ id: i, state: s.state, archivedAt: s.archivedAt })) });
    const s = spaces.get(id);
    if (verb === 'create') {
      if (s) return out(409, { ok: false, text: 'exists' });
      const gateToken = crypto.randomBytes(32).toString('hex');
      const n = { state: 'running', uid: uid++, gateToken, archivedAt: null, gate: await fakeGate(id, gateToken, seen) };
      spaces.set(id, n);
      return out(201, view(id, n));
    }
    if (!s) return out(404, { ok: false, text: 'no such space' });
    if (!verb) return out(200, view(id, s));
    if (verb === 'stop') s.state = 'stopped';
    if (verb === 'archive') { s.state = 'archived'; s.archivedAt = Math.floor(Date.now() / 1000); }
    if (verb === 'start') { s.state = 'running'; s.archivedAt = null; }
    if (verb === 'delete') { s.gate.close(); spaces.delete(id); return out(200, { id, state: 'absent' }); }
    out(200, view(id, s));
  });
  await listen(srv, socket);
  t.after(() => { srv.close(); for (const s of spaces.values()) s.gate.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { env: { GFW_PROVISIONER_SOCKET: socket, GFW_PROVISIONER_TOKEN_FILE: tokenFile }, spaces, calls, seen };
}

// Two people, each signed up with a passkey and each with a space of their own: bob, the first
// admin (the console's invite), and alice, whom he invited. Two, because two seats are free.
async function company(t) {
  const prov = await fakeProvisioner(t);
  const s = await spacesServer(t, { preload: false, env: prov.env });
  const b = await s.firstAdmin('bob');
  const inv = await s.invite(b.login, 'alice');
  assert.equal(inv.status, 200, inv.text);
  const a = await s.join(inv.token, 'alice');
  assert.equal(a.status, 200, a.text);
  const alice = { login: a.login, auth: a.auth, id: a.body.user.id };
  const bob = { login: b.login, auth: b.auth, id: b.body.user.id };
  for (const p of [alice, bob]) assert.ok(prov.spaces.has(p.id), `no space was made for ${p.id}: ${JSON.stringify(prov.calls)}`);
  assert.notEqual(alice.id, bob.id);
  return { s, prov, alice, bob };
}

test('through the real Team server, a person reaches only their own space', async (t) => {
  const { s, prov, alice, bob } = await company(t);
  const before = prov.seen.length;
  const tries = [
    ['GET', '/api/ghosts'],
    ['GET', `/api/ghosts?user=${bob.id}&space=${bob.id}&id=${bob.id}`],
    ['GET', `/api/session?project=ghosts&session=${bob.id}-ghost&owner=${bob.id}`],
    ['GET', '/api/pane?project=ghosts&session=x', { 'X-Space': bob.id, 'X-Forwarded-For': '127.0.0.1' }],
    ['GET', '/api/models?project=ghosts&session=x'],
    ['POST', '/api/ghosts/start', { body: { ghost: 'x', user: bob.id, space: bob.id } }],
    ['POST', '/api/act', { body: { tool: 'fleet_send', args: { project: 'ghosts', session: 'x', prompt: 'hi' }, owner: bob.id } }],
  ];
  for (const [m, route, o = {}] of tries) {
    const r = await s.call(m, route, o.body, alice.login, o.body ? {} : o);
    assert.equal(r.status, 200, `${m} ${route}: ${r.text}`);
    assert.equal(r.body.space, alice.id, `${m} ${route} reached ${r.body.space}`);
  }
  const during = prov.seen.slice(before);
  const aliceToken = prov.spaces.get(alice.id).gateToken;
  assert.ok(during.length >= tries.length);
  assert.ok(during.every((x) => x.space === alice.id && x.auth === `Bearer ${aliceToken}`), JSON.stringify(during));
  assert.ok(during.every((x) => x.cookie === undefined), 'the session cookie reached a space');
  assert.equal(during.find((x) => x.url === '/api/verb')?.body, JSON.stringify({ tool: 'fleet_send', args: { project: 'ghosts', session: 'x', prompt: 'hi' } }));
  // And bob, the same way, reaches bob.
  const b = await s.call('GET', `/api/ghosts?user=${alice.id}`, undefined, bob.login);
  assert.equal(b.body.space, bob.id);
  // No answer to alice carried bob's gate token, or her own.
  const bobToken = prov.spaces.get(bob.id).gateToken;
  assert.equal(s.answers.some((a) => a.includes(aliceToken) || a.includes(bobToken)), false, 'a gate token reached a browser');
});

test('the shared fleet\'s routes are 404 in spaces mode, and the app is Ghosts', async (t) => {
  const { s, prov, alice } = await company(t);
  const before = prov.seen.length;
  for (const p of ['/api/projects', '/api/tasks', '/api/activity', '/api/automations', '/api/users'])
    assert.equal((await s.call('GET', p, undefined, alice.login)).status, 404, p);
  assert.equal((await s.call('POST', '/api/term/open', { project: 'ghosts' }, alice.login)).status, 404);
  assert.equal(prov.seen.length, before, 'a refused route reached a space');
  const me = await s.call('GET', '/api/me', undefined, alice.login);
  assert.equal(me.body.user.uiMode, 'ghosts');
  const st = await s.call('GET', '/api/space/state', undefined, alice.login);
  assert.deepEqual({ state: st.body.state, ready: st.body.ready }, { state: 'running', ready: true });
  // Without a sign-in, nothing reaches any space.
  assert.equal((await s.call('GET', '/api/ghosts')).status, 401);
  assert.equal(prov.seen.filter((x) => x.url !== '/api/health').length, before);
});

test('a deactivated person is stopped, their passkey refused, and the relay never reaches their space', async (t) => {
  // bob, the admin, deactivates alice.
  const { s, prov, alice, bob } = await company(t);
  assert.equal((await s.call('GET', '/api/ghosts', undefined, alice.login)).body.space, alice.id);
  const off = await s.call('POST', '/api/admin/people/deactivate', { id: alice.id }, bob.login);
  assert.equal(off.status, 200, off.text);
  const order = prov.calls.filter(([v, id]) => id === alice.id && ['stop', 'archive'].includes(v)).map(([v]) => v);
  assert.deepEqual(order, ['stop', 'archive']);
  assert.equal(prov.spaces.get(alice.id).state, 'archived');
  const before = prov.seen.filter((x) => x.space === alice.id).length;
  // The session alice already had is gone, and so is the way back in.
  assert.equal((await s.call('GET', '/api/ghosts', undefined, alice.login)).status, 401);
  const again = await s.signIn(alice.auth);
  assert.notEqual(again.status, 200, 'a deactivated person signed in with their passkey');
  assert.equal(again.login, null);
  assert.equal(prov.seen.filter((x) => x.space === alice.id).length, before, 'a request reached a deactivated space');
  // bob's own space is untouched.
  assert.equal((await s.call('GET', '/api/ghosts', undefined, bob.login)).body.space, bob.id);
});
