// The Team server's relay picks a space from who is signed in, and from nothing a request says.
// Two people, two fake gates; every way a request could try to name the other person's space
// still lands on the signed-in person's own gate, with their own gate token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createSpaces } from '../../team/server/spaces.mjs';

const TOK = { alice: 'a'.repeat(64), bob: 'b'.repeat(64) };
const ADDR = { alice: '172.30.1.2', bob: '172.30.2.2' };

async function fakeGate(who, seen) {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ who, method: req.method, url: req.url, auth: req.headers.authorization, body, cookie: req.headers.cookie });
      if (req.headers.authorization !== `Bearer ${TOK[who]}`) { res.writeHead(401); return res.end('{"ok":false}'); }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'evil=1' });
      res.end(JSON.stringify({ ok: true, space: who, url: req.url, ghosts: [`${who}-ghost`] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return srv;
}

async function rig() {
  const seen = [];
  const gates = { alice: await fakeGate('alice', seen), bob: await fakeGate('bob', seen) };
  const portOf = { [ADDR.alice]: gates.alice.address().port, [ADDR.bob]: gates.bob.address().port };
  const calls = [];
  const client = { call: async (verb, id) => {
    calls.push([verb, id]);
    if (verb === 'list') return { status: 200, json: { spaces: Object.keys(TOK).map((i) => ({ id: i, state: 'running' })) } };
    if (!TOK[id]) return { status: 404, json: { ok: false, text: 'no such space' } };
    // As the provisioner states it: the gate's whole endpoint.
    return { status: 200, json: { id, state: 'running', address: `${ADDR[id]}:8790`, gateToken: TOK[id] } };
  } };
  // Only the address is redirected to the fake; the token and the path are what spaces.mjs chose.
  const connect = (o) => http.request({ ...o, host: '127.0.0.1', port: portOf[o.host] });
  const spaces = createSpaces({ client, connect, clock: () => Date.now() });
  const audits = [];
  const deps = {
    body: (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b ? JSON.parse(b) : {})); }),
    rawBody: (req) => new Promise((r) => { const c = []; req.on('data', (x) => c.push(x)); req.on('end', () => r(Buffer.concat(c))); }),
    send: (res, status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); },
    audit: (row) => audits.push(row),
    selfUser: (u) => ({ id: u.id, name: u.id }),
  };
  // A stand-in for the Team server: the signed-in person comes from a header only this rig
  // sets (the real server takes it from the session cookie). Nothing else in the request is
  // looked at to pick a space.
  const server = http.createServer(async (req, res) => {
    const me = { id: req.headers['x-rig-me'] };
    const url = new URL(req.url, 'http://x');
    try { if (!(await spaces.route(req, res, url, me, deps))) deps.send(res, 299, { passedOn: true }); }
    catch (e) { if (!res.headersSent) deps.send(res, e.status || 500, { ok: false, text: e.message }); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (me, method, path, { body, headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'x-rig-me': me, 'content-type': 'application/json', ...headers }, body });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  const close = () => { server.close(); gates.alice.close(); gates.bob.close(); };
  return { req, seen, calls, audits, spaces, close };
}

test('a person reaches only their own space, however the request names someone else', async () => {
  const r = await rig();
  try {
    const tries = [
      ['GET', '/api/ghosts'],
      ['GET', '/api/ghosts?user=bob&space=bob&id=bob'],
      ['GET', '/api/session?project=ghosts&session=bob-ghost&owner=bob'],
      ['GET', '/api/pane?project=ghosts&session=x', { headers: { 'x-space': 'bob', 'x-forwarded-for': ADDR.bob, host: 'bob' } }],
      ['POST', '/api/ghosts/start', { body: JSON.stringify({ ghost: 'x', user: 'bob', space: 'bob', address: ADDR.bob }) }],
      ['POST', '/api/act', { body: JSON.stringify({ tool: 'fleet_send', args: { project: 'ghosts', session: 'x', prompt: 'hi' }, owner: 'bob' }) }],
    ];
    for (const [m, p, o] of tries) {
      const a = await r.req('alice', m, p, o);
      assert.equal(a.status, 200, `${m} ${p}`);
      assert.equal(a.json.space, 'alice', `${m} ${p} reached ${a.json.space}`);
    }
    assert.ok(r.seen.every((s) => s.who === 'alice' && s.auth === `Bearer ${TOK.alice}`), JSON.stringify(r.seen));
    // And bob, the same way, reaches bob.
    const b = await r.req('bob', 'GET', '/api/ghosts?user=alice');
    assert.equal(b.json.space, 'bob');
    // The provisioner was only ever asked about the signed-in person.
    assert.deepEqual([...new Set(r.calls.map(([, id]) => id))].sort(), ['alice', 'bob']);
    assert.ok(r.calls.filter(([, id]) => id === 'bob').length >= 1);
  } finally { r.close(); }
});

test('nothing the browser sent but the body reaches the gate, and nothing the gate set comes back', async () => {
  const r = await rig();
  try {
    const a = await r.req('alice', 'GET', '/api/ghosts', { headers: { cookie: 'gfw=session-secret' } });
    assert.equal(a.status, 200);
    assert.equal(a.headers.get('set-cookie'), null, 'a cookie the container set reached the browser');
    assert.equal(r.seen[0].cookie, undefined, 'the browser cookie reached the container');
  } finally { r.close(); }
});

test('/api/act becomes the space\'s own /api/verb, with tool and args only', async () => {
  const r = await rig();
  try {
    await r.req('alice', 'POST', '/api/act', { body: JSON.stringify({ tool: 'fleet_send', args: { project: 'ghosts', session: 'g', prompt: 'p' }, confirm: true, owner: 'bob' }) });
    const s = r.seen.at(-1);
    assert.equal(s.url, '/api/verb');
    assert.deepEqual(JSON.parse(s.body), { tool: 'fleet_send', args: { project: 'ghosts', session: 'g', prompt: 'p' } });
  } finally { r.close(); }
});

test('the Ghostfleet app\'s routes are 404 in spaces mode, and the server\'s own are passed on', async () => {
  const r = await rig();
  try {
    for (const p of ['/api/projects', '/api/term/open', '/api/automations', '/api/tasks', '/api/route', '/api/activity', '/api/presence', '/api/lead'])
      assert.equal((await r.req('alice', 'GET', p)).status, 404, p);
    for (const p of ['/api/logout', '/api/admin/users', '/api/lang'])
      assert.equal((await r.req('alice', 'GET', p)).status, 299, p);
    assert.equal(r.seen.length, 0, 'a refused route reached a gate');
    const me = await r.req('alice', 'GET', '/api/me');
    assert.equal(me.json.user.uiMode, 'ghosts');
  } finally { r.close(); }
});

test('an id that is not a space id never reaches the provisioner', async () => {
  const r = await rig();
  try {
    for (const bad of ['../bob', 'Bob', 'a b', 'x'.repeat(33), ''])
      assert.notEqual((await r.req(bad, 'GET', '/api/ghosts')).status, 200, bad);
    assert.equal(r.calls.length, 0, JSON.stringify(r.calls));
  } finally { r.close(); }
});

test('the login code reaches the gate and appears in no audit row and no answer', async () => {
  const r = await rig();
  const CODE = 'SENTINEL-code-7f3a9c#state';
  try {
    const a = await r.req('alice', 'POST', '/api/space/login/code', { body: JSON.stringify({ code: CODE }) });
    assert.equal(a.status, 200);
    const s = r.seen.at(-1);
    assert.equal(s.url, '/gate/login/code');
    assert.deepEqual(JSON.parse(s.body), { code: CODE });
    assert.equal(JSON.stringify(r.audits).includes('SENTINEL'), false, 'the code is in the audit');
    assert.equal(JSON.stringify(a.json).includes('SENTINEL'), false, 'the code came back in the answer');
    assert.equal(r.audits.at(-1).output, 'login code relayed');
  } finally { r.close(); }
});

test('a gate is asked what the Team server has to ask it, its place on the relay too, and nothing else', async () => {
  const r = await rig();
  try {
    for (const p of ['/gate/relay', '/gate/relay/join', '/gate/relay/pair', '/gate/relay/revoke', '/gate/usage']) {
      await r.spaces.gate('alice', p, { method: 'POST', body: {} });
      assert.equal(r.seen.at(-1).url, p);
    }
    const n = r.seen.length;
    for (const p of ['/gate/relay/', '/gate/relay/link', '/gate/relayx', '/gate/relay/pair?x=1', '/gate/share/../relay', '/api/ghosts'])
      await assert.rejects(r.spaces.gate('alice', p), { status: 400 }, p);
    assert.equal(r.seen.length, n);
  } finally { r.close(); }
});

test('the space\'s state says whether it is ready, and carries no address or token', async () => {
  const r = await rig();
  try {
    const a = await r.req('alice', 'GET', '/api/space/state');
    assert.equal(a.status, 200);
    assert.deepEqual(Object.keys(a.json).sort(), ['archivedAt', 'fresh', 'ok', 'quiet', 'ready', 'restart', 'state']);
    assert.equal(a.json.state, 'running');
    assert.equal(a.json.ready, true);
    const text = JSON.stringify(a.json);
    assert.equal(text.includes(TOK.alice) || text.includes(ADDR.alice), false, text);
    assert.equal(r.seen.at(-1).url, '/api/health');
    assert.equal((await r.req('carol', 'GET', '/api/space/state')).json.state, 'absent');
  } finally { r.close(); }
});
