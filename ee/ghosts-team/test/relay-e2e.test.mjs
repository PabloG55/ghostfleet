// The relay end to end: the REAL Team server (index.mjs, spaces mode, real mode) with the REAL
// spaces.mjs, signing people in with a software passkey, against a provisioner that speaks the
// real socket protocol and one gate per space that answers only to its own token. The rows in
// spaces.test.mjs hold the relay on its own; these hold that the server hands it the signed-in
// person and nothing else, and that leaving closes the way in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spacesServer } from '../../team/test/helpers/spaces-rig.mjs';
import { fakeProvisioner } from './fake-provisioner.mjs';

// Two people, each signed up with a passkey and each with a space of their own: bob, the first
// admin (the console's invite), and alice, whom he invited. Two, because two seats are free.
async function company(t) {
  const prov = await fakeProvisioner(t);
  // The real spaces.mjs, with a clock a row can move on.
  const s = await spacesServer(t, { env: { ...prov.env, TEST_SPACES_REAL: '1' } });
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

// No ghost is made or started in a space whose Claude is not connected: the relay refuses it with a
// code the page knows and the words its New ghost button says, before anything reaches the space,
// instead of the space starting a session that stops at Claude's sign-in and reporting a raw
// 30-second timeout. What decides is the space's own login, asked at the moment of each request.
//   Watched red: the guard taken out of the ghost-verb branch (the create reaches the space), out of
// /api/act (Wake reaches it), and the answer read from the account's mark instead of the space (a
// login that lapsed after the stepper goes through).
test('a ghost is not made or started without Claude: a clear code and the words, and nothing reaches the space', async (t) => {
  const { s, prov, alice } = await company(t);
  prov.logins.set(alice.id, { state: 'idle' });
  const relayed = () => prov.seen.filter((x) => x.space === alice.id && x.url !== '/gate/login/status' && x.url !== '/api/health').map((x) => x.url);
  const before = relayed().length;
  const me = await s.call('GET', '/api/me/space', undefined, alice.login);
  assert.equal(me.body.onboarded, null, 'the stepper opens by itself');

  const starts = [
    ['/api/ghosts/new', { name: 'Scout' }],
    ['/api/ghosts/start', { ghost: 'scout' }],
    ['/api/ghosts/setup', {}],
    ['/api/ghosts/setup', { slug: 'scout', answer: { step: 'role', value: 'Research' } }],
    ['/api/act', { tool: 'fleet_wake', args: { project: 'ghosts', session: 'scout' } }],
    ['/api/act', { tool: 'fleet_reopen', args: { project: 'ghosts', session: 'scout' } }],
    ['/api/me/onboarded', {}],
  ];
  for (const [route, body] of starts) {
    const r = await s.call('POST', route, body, alice.login);
    assert.equal(r.status, 409, `${route} ${JSON.stringify(body)}: ${r.text}`);
    assert.deepEqual(r.body, { ok: false, code: 'claude-not-connected', text: 'Connect Claude first' }, route);
  }
  const es = await s.call('POST', '/api/ghosts/new', { name: 'Scout' }, alice.login, { 'X-GFW-Lang': 'es' });
  assert.deepEqual(es.body, { ok: false, code: 'claude-not-connected', text: 'Conecta Claude primero' });
  assert.deepEqual(relayed().slice(before), [], 'a refused create or start reached the space');
  assert.equal(s.answers.some((a) => /showed no prompt|Syntax theme/.test(a)), false);

  // What starts nothing passes: the list, an intro's name, a message to a ghost that is running.
  for (const [m, route, body] of [['GET', '/api/ghosts'], ['POST', '/api/ghosts/setup', { slug: 'scout', answer: { step: 'name', value: 'Scout' } }],
    ['POST', '/api/act', { tool: 'fleet_send', args: { project: 'ghosts', session: 'scout', prompt: 'hi' } }]])
    assert.equal((await s.call(m, route, body, alice.login)).status, 200, route);

  // Connected in another tab since the page loaded: it goes through at once, and the mark is set.
  prov.logins.set(alice.id, { state: 'connected', account: 'alice@acme.example' });
  const made = await s.call('POST', '/api/ghosts/new', { name: 'Scout' }, alice.login);
  assert.equal(made.status, 200, made.text);
  assert.equal(made.body.url, '/api/ghosts/new');
  const after = await s.call('GET', '/api/me/space', undefined, alice.login);
  assert.equal(typeof after.body.onboarded, 'number', 'the first sight of the login marks the stepper done');
  // And a login that lapses later is refused again, mark or no mark: nothing here is remembered.
  prov.logins.set(alice.id, { state: 'idle' });
  const lapsed = await s.call('POST', '/api/ghosts/start', { ghost: 'scout' }, alice.login);
  assert.equal(lapsed.status, 409);
  assert.equal(lapsed.body.code, 'claude-not-connected');
  assert.equal((await s.call('GET', '/api/me/space', undefined, alice.login)).body.onboarded, after.body.onboarded, 'the mark is never unset');
  // A gate that does not answer is the space's error, not a reason to start a ghost.
  prov.logins.set(alice.id, 'down');
  const n = relayed().length;
  const down = await s.call('POST', '/api/ghosts/new', { name: 'Scout' }, alice.login);
  assert.equal(down.status, 502, down.text);
  assert.equal(relayed().length, n, 'a create reached a space whose login could not be read');
});

test('a space whose sandbox is dead says so, is not said to start, and nothing of its person is deleted', async (t) => {
  const { s, prov, alice, bob } = await company(t);
  const get = async (p, who = alice) => (await s.call('GET', p, undefined, who.login)).body;
  const mine = prov.spaces.get(alice.id);
  const leave = async (login) => {
    const o = await s.call('POST', '/api/me/delete/options', {}, login);
    return s.call('POST', '/api/me/delete', { confirm: true, credential: alice.auth.get(o.body.options, { origin: 'https://ghosts.acme.example' }) }, login);
  };
  // The other direction first: one that really is starting runs without an address too.
  mine.starting = true;
  s.advance(60000);                       // past the address the server remembers
  assert.deepEqual([(await get('/api/ghosts')).state, (await get('/api/space/state')).state, (await get('/api/me/space')).state], ['running', 'running', 'active']);
  mine.starting = false; mine.stuck = Date.now(); prov.calls.length = 0;
  const no = await s.call('GET', '/api/ghosts', undefined, alice.login);
  assert.deepEqual([no.status, no.body.state], [503, 'stuck']);
  assert.doesNotMatch(no.body.text, /starting|looked at/, 'nor that somebody knows of it: nobody is told');
  const st = await get('/api/space/state');
  assert.deepEqual([st.state, st.ready], ['stuck', false]);
  assert.equal((await get('/api/me/space')).state, 'stuck');
  assert.match((await get('/api/space/login/status')).error, /has to be mended there/);
  assert.deepEqual((await get('/api/admin/people', bob)).people.map((p) => [p.id, p.state]).sort(), [[alice.id, 'stuck'], [bob.id, 'active']].sort());
  assert.equal((await get('/api/space/state', bob)).ready, true, 'somebody else\'s space is not touched by it');
  // Their own deletion, and the admin's: refused before anything, and still signed in.
  const left = await leave(alice.login);
  assert.equal(left.status, 503); assert.match(left.body.text, /nothing can be deleted/);
  assert.equal((await s.call('POST', '/api/admin/people/delete', { id: alice.id, name: 'alice' }, bob.login)).status, 503);
  assert.equal((await s.call('GET', '/api/me', undefined, alice.login)).status, 200);
  assert.deepEqual(prov.calls.filter(([v]) => !['status', 'list'].includes(v)), [], 'nothing was asked of it that it cannot do');
  // Closed by the admin: the person is out at once, it is said that the space is not, and the list goes on saying it.
  const closed = await s.call('POST', '/api/admin/people/deactivate', { id: alice.id }, bob.login);
  assert.equal(closed.status, 502); assert.match(closed.body.text, /account is closed, but its space could not be stopped/);
  assert.equal((await s.call('GET', '/api/me', undefined, alice.login)).status, 401);
  const row = (await get('/api/admin/people', bob)).people.find((p) => p.id === alice.id);
  assert.deepEqual([row.state, row.stuck], ['deactivated', true]);
  for (const [verb, more] of [['reactivate', {}], ['delete', { name: 'alice' }]]) {
    const r = await s.call('POST', `/api/admin/people/${verb}`, { id: alice.id, ...more }, bob.login);
    assert.equal(r.status, 503, verb); assert.match(r.body.text, /is down until root has ended it.*Nothing was changed/, verb);
  }
  // Root ended it: the account opens again, its space is up, and now it can go.
  delete mine.stuck;
  assert.equal((await s.call('POST', '/api/admin/people/reactivate', { id: alice.id }, bob.login)).status, 200);
  alice.login = (await s.signIn(alice.auth)).login;
  assert.equal((await get('/api/space/state')).ready, true);
  assert.equal((await leave(alice.login)).status, 200);
  assert.equal(prov.spaces.has(alice.id), false);
});
