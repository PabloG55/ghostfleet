// Spaces mode's people (server/people.mjs): invites, passkey sign-up and sign-in, leaving, the
// retention sweep, and what an admin may see. The HTTP rows run the real server process in REAL
// mode, so the license counts, with the provisioner faked and recording (helpers/spaces-fake.mjs).
// The sweep and the order of a deactivation are asked of createPeople directly, with a clock the
// row turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spacesServer } from './helpers/spaces-rig.mjs';
import { createSpacesFake, JUNK } from './helpers/spaces-fake.mjs';
import { authenticator } from './helpers/webauthn-soft.mjs';
import { createPeople, spaceId, ID_RE, usageNumbers, DAY } from '../server/people.mjs';
import { createUsers, hashPw } from '../server/users.mjs';
import { createLicense } from '../server/license.mjs';
import { clientIp } from '../server/proxy.mjs';

const ORIGIN = 'https://ghosts.acme.example';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const opsFor = (s, id) => s.spaces().filter(c => c.id === id && c.op !== 'gate').map(c => c.op);

test('without GFW_SPACES the server is the one it was: passwords, and no people routes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-nospaces-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  createUsers(path.join(root, 'data', 'real')).add('admin', 'a-long-password-123', { role: 'admin' });
  const s = await spacesServer(t, { root, env: { GFW_SPACES: '' } });
  const h = await s.call('GET', '/api/health');
  assert.equal(h.body.spaces, undefined);
  const login = await s.call('POST', '/api/login', { name: 'admin', password: 'a-long-password-123' });
  assert.equal(login.status, 200);
  assert.ok(!/Secure/.test(login.cookie), 'no Secure flag unless spaces mode put an https origin there');
  assert.equal((await s.call('POST', '/api/join/look', { token: 'x'.repeat(43) })).status, 401);
  assert.equal((await s.call('POST', '/api/passkey/options', {})).status, 401);
  assert.equal(s.spaces().length, 0);
});

test('spaces mode has no passwords: the password routes are not there', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  assert.equal((await s.call('POST', '/api/login', { name: 'admin', password: 'whatever-it-is-123' })).status, 404);
  assert.equal((await s.call('POST', '/api/password', { old: 'a', new: 'b'.repeat(12) }, admin)).status, 404);
  assert.equal((await s.call('POST', '/api/admin/users', { name: 'toolbox' }, admin)).status, 404);
  assert.equal((await s.call('POST', '/api/admin/users/reset', { id: 'admin' }, admin)).status, 404);
  const h = await s.call('GET', '/api/health', undefined, admin);
  assert.deepEqual([h.body.spaces, h.body.admin, h.body.user.id], [true, true, 'admin']);
});

test('invite-admin: a one-time link for the first admin, refused once there is one unless --another', async (t) => {
  const s = await spacesServer(t);
  const first = await s.cli('invite-admin', 'admin');
  assert.equal(first.code, 0, first.stderr);
  const link = first.stdout.split('\n').find(l => l.startsWith(`${ORIGIN}/join#`));
  assert.ok(link, first.stdout);
  const token = s.tokenOf(link);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  const onDisk = fs.readFileSync(path.join(s.dir, 'invites.json'), 'utf8');
  assert.ok(!onDisk.includes(token), 'the token is not on disk');
  assert.ok(onDisk.includes(sha(token)), 'its sha256 is');
  assert.equal((await s.join(token, 'admin')).status, 200);
  const again = await s.cli('invite-admin', 'scratch');
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, /already an admin/);
  assert.equal((await s.cli('invite-admin', 'scratch', '--another')).code, 0);
  const noOrigin = await s.cli('invite-admin', 'scratch', '--another', { GFW_PUBLIC_ORIGIN: '' });
  assert.notEqual(noOrigin.code, 0);
  assert.match(noOrigin.stderr, /GFW_PUBLIC_ORIGIN/);
});

test('an invite is used once, only its hash is kept, and it can be revoked', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  const inv = await s.invite(admin, 'Sam Rivera');
  assert.equal(inv.status, 200, inv.text);
  assert.ok(inv.body.link.startsWith(`${ORIGIN}/join#`));
  const onDisk = fs.readFileSync(path.join(s.dir, 'invites.json'), 'utf8');
  assert.ok(!onDisk.includes(inv.token));
  assert.ok(onDisk.includes(sha(inv.token)));
  const look = await s.call('POST', '/api/join/look', { token: inv.token });
  assert.deepEqual([look.status, look.body.name, look.body.role], [200, 'Sam Rivera', 'member']);

  const sam = await s.join(inv.token, 'Sam Rivera');
  assert.equal(sam.status, 200, sam.text);
  assert.equal(sam.body.user.id, 'sam-rivera');
  assert.deepEqual(opsFor(s, 'sam-rivera'), ['create'], 'the space is made at sign-up');
  const twice = await s.join(inv.token, 'Sam Rivera', authenticator());
  assert.equal(twice.status, 404);
  assert.match(twice.body.text, /already used/);

  // Revoked before use: dead.
  const del = await s.call('POST', '/api/admin/people/delete', { id: 'sam-rivera', name: 'Sam Rivera' }, admin);
  assert.equal(del.status, 200, del.text);
  const r = await s.invite(admin, 'toolbox');
  assert.equal((await s.call('POST', '/api/admin/invites/revoke', { id: r.body.invite.id }, admin)).status, 200);
  assert.equal((await s.join(r.token, 'toolbox')).status, 404);
  assert.equal((await s.call('GET', '/api/admin/people', undefined, admin)).body.invites.length, 0);
});

test('an invite expires after seven days', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  const inv = await s.invite(admin, 'Sam Rivera');
  s.advance((7 * DAY - 60) * 1000);
  assert.equal((await s.call('POST', '/api/join/look', { token: inv.token })).status, 200, 'a minute before: still good');
  s.advance((7 * DAY + 1) * 1000);
  const late = await s.join(inv.token, 'Sam Rivera');
  assert.equal(late.status, 404);
  assert.match(late.body.text, /expired/);
});

test('the seat check runs when the invite is made AND when it is used', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;                       // 1 of the free 2
  const a = await s.invite(admin, 'Sam Rivera'), b = await s.invite(admin, 'toolbox');
  assert.deepEqual([a.status, b.status], [200, 200], 'invites are not seats');
  // b's sign-up screen opens while a seat is still free…
  const bOpts = await s.call('POST', '/api/join/options', { token: b.token, name: 'toolbox' });
  assert.equal(bOpts.status, 200);
  assert.equal((await s.join(a.token, 'Sam Rivera')).status, 200);   // 2 of 2
  // …and is refused at the moment the seat would be taken.
  const auth = authenticator();
  const late = await s.call('POST', '/api/join/finish', { token: b.token, name: 'toolbox', credential: auth.create(bOpts.body.options, { origin: ORIGIN }) });
  assert.equal(late.status, 403, late.text);
  assert.match(late.body.text, /2 are free/);
  assert.equal((await s.call('POST', '/api/join/options', { token: b.token, name: 'toolbox' })).status, 403);
  const c = await s.invite(admin, 'scratch');
  assert.equal(c.status, 403, 'no more invites past the seats');
  assert.equal(opsFor(s, 'toolbox').length, 0, 'no space for a refused sign-up');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'invites.json'), 'utf8')).invites.find(i => i.name === 'toolbox').used, null, 'the refused invite stays unused');
});

// ── races: the server takes requests concurrently, so a check and the write it guards must have no
// await between them. The fake provisioner gives way to the event loop on every call here, as a real
// one does while Docker works; without that, the two requests below could never interleave.
const RACE = { env: { TEST_SPACES_YIELD_MS: '150' } };
const finishOf = async (s, token, name) => {
  const o = await s.call('POST', '/api/join/options', { token, name });
  assert.equal(o.status, 200, o.text);
  return { token, name, credential: authenticator().create(o.body.options, { origin: ORIGIN }) };
};
const peopleOf = async (s, admin) => (await s.call('GET', '/api/admin/people', undefined, admin)).body.people;

test('two sign-ups racing on one invite make one account, and the other is told it was used', async (t) => {
  const s = await spacesServer(t, RACE);
  const admin = (await s.firstAdmin()).login;                       // 1 of the free 2
  const inv = await s.invite(admin, 'Sam Rivera');
  // Two tabs, two passkeys, each from its own challenge, finishing at once.
  const tabs = [await finishOf(s, inv.token, 'Sam Rivera'), await finishOf(s, inv.token, 'Sam Rivera')];
  const rs = await Promise.all(tabs.map((b) => s.call('POST', '/api/join/finish', b)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 404], rs.map((r) => `${r.status} ${r.text}`).join(' | '));
  assert.match(rs.find((r) => r.status === 404).body.text, /already used/);
  const people = await peopleOf(s, admin);
  assert.equal(people.length, 2, `one invite made ${people.length - 1} accounts: ${people.map((p) => p.id).join(', ')}`);
  assert.equal(s.spaces().filter((c) => c.op === 'create').length, 2, 'a space for the admin and one for the invite');
});

test('two invites racing for the one free seat make one account', async (t) => {
  const s = await spacesServer(t, RACE);
  const admin = (await s.firstAdmin()).login;                       // 1 of the free 2
  const a = await s.invite(admin, 'Sam Rivera'), b = await s.invite(admin, 'toolbox');
  const both = [await finishOf(s, a.token, 'Sam Rivera'), await finishOf(s, b.token, 'toolbox')];
  const rs = await Promise.all(both.map((x) => s.call('POST', '/api/join/finish', x)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 403], rs.map((r) => `${r.status} ${r.text}`).join(' | '));
  assert.equal((await peopleOf(s, admin)).length, 2, 'two accounts on one free seat');
  // The two racing invites only: the first admin came in through the console's invite.
  const used = JSON.parse(fs.readFileSync(path.join(s.dir, 'invites.json'), 'utf8')).invites
    .filter((i) => ['Sam Rivera', 'toolbox'].includes(i.name) && i.used);
  assert.equal(used.length, 1, 'the refused invite stays unused');
});

test('two reactivations racing for the one free seat bring back one person', async (t) => {
  const s = await spacesServer(t, RACE);
  const admin = (await s.firstAdmin()).login;                       // 1 of the free 2
  const ids = [];
  for (const name of ['Sam Rivera', 'toolbox']) {                   // each joins (2 of 2), then leaves (1 of 2)
    const inv = await s.invite(admin, name);
    const j = await s.join(inv.token, name);
    assert.equal(j.status, 200, j.text);
    ids.push(j.body.user.id);
    assert.equal((await s.call('POST', '/api/admin/people/deactivate', { id: j.body.user.id }, admin)).status, 200);
  }
  const rs = await Promise.all(ids.map((id) => s.call('POST', '/api/admin/people/reactivate', { id }, admin)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 403], rs.map((r) => `${r.status} ${r.text}`).join(' | '));
  const active = (await peopleOf(s, admin)).filter((p) => p.state === 'active');
  assert.equal(active.length, 2, `${active.length} active on 2 seats: ${active.map((p) => p.id).join(', ')}`);
});

test('sign-in by passkey: another origin, another rp id, a reused challenge and a backwards counter are refused', async (t) => {
  const s = await spacesServer(t);
  const first = await s.firstAdmin();
  const auth = first.auth;
  const ok = await s.signIn(auth);
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.cookie, /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure/);
  assert.equal((await s.call('GET', '/api/me', undefined, ok.login)).body.user.id, 'admin');

  assert.equal((await s.signIn(auth, { origin: 'https://evil.example' })).status, 401);
  assert.equal((await s.signIn(auth, { rpId: 'acme.example' })).status, 401);
  // The same challenge, answered again with a fresh signature.
  const opts = await s.call('POST', '/api/passkey/options', {});
  assert.equal((await s.call('POST', '/api/passkey/signin', { credential: auth.get(opts.body.options, { origin: ORIGIN }) })).status, 200);
  assert.equal((await s.call('POST', '/api/passkey/signin', { credential: auth.get(opts.body.options, { origin: ORIGIN }) })).status, 401);
  const before = auth.counter;
  const back = await s.signIn(auth, { count: before - 1 });
  assert.equal(back.status, 401);
  assert.match(back.body.text, /counter/);
  assert.equal((await s.signIn(auth, { count: before + 1 })).status, 200);
  // And a passkey from another sign-up of the same name is just unknown.
  assert.equal((await s.signIn(authenticator())).status, 401);
});

test('deactivate: disabled, logins gone, passkey refused, the space stopped THEN archived; reactivate starts it', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  const sam = await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera');
  assert.equal((await s.call('GET', '/api/me', undefined, sam.login)).status, 200);

  assert.equal((await s.call('POST', '/api/admin/people/deactivate', { id: 'admin' }, admin)).status, 409, 'not yourself');
  const d = await s.call('POST', '/api/admin/people/deactivate', { id: 'sam-rivera' }, admin);
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(opsFor(s, 'sam-rivera'), ['create', 'stop', 'archive']);
  assert.equal((await s.call('GET', '/api/me', undefined, sam.login)).status, 401, 'their open login is gone');
  const refused = await s.signIn(sam.auth);
  assert.equal(refused.status, 401);
  assert.match(refused.body.text, /deactivated/);
  const logins = JSON.parse(fs.readFileSync(path.join(s.dir, 'logins.json'), 'utf8'));
  assert.ok(!Object.values(logins).some(l => l.user === 'sam-rivera'), 'no login of theirs on disk');

  const row = (await s.call('GET', '/api/admin/people', undefined, admin)).body.people.find(p => p.id === 'sam-rivera');
  assert.equal(row.state, 'deactivated');
  assert.ok(Math.abs(row.until - (d.body.until)) < 2 && row.until - Math.floor(Date.now() / 1000) > 29 * DAY, 'kept for 30 days');
  assert.ok(s.activity().some(r => r.verb === 'deactivate' && r.subject === 'Sam Rivera' && /data kept until/.test(r.output)));
  // The disabled flag cannot be flipped around the containers.
  assert.equal((await s.call('POST', '/api/admin/users/update', { id: 'sam-rivera', disabled: false }, admin)).status, 400);

  const re = await s.call('POST', '/api/admin/people/reactivate', { id: 'sam-rivera' }, admin);
  assert.equal(re.status, 200, re.text);
  assert.deepEqual(opsFor(s, 'sam-rivera'), ['create', 'stop', 'archive', 'start']);
  assert.equal((await s.signIn(sam.auth)).status, 200, 'their passkey works again');
});

test('delete now: the typed name, the space removed, the account and passkeys gone, the seat free', async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  const sam = await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera');
  assert.equal((await s.invite(admin, 'toolbox')).status, 403, 'full');
  assert.equal((await s.call('POST', '/api/admin/people/delete', { id: 'sam-rivera', name: 'sam' }, admin)).status, 400);
  assert.deepEqual(opsFor(s, 'sam-rivera'), ['create']);
  const del = await s.call('POST', '/api/admin/people/delete', { id: 'sam-rivera', name: 'Sam Rivera' }, admin);
  assert.equal(del.status, 200, del.text);
  assert.deepEqual(opsFor(s, 'sam-rivera'), ['create', 'remove']);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(s.dir, 'users.json'), 'utf8')).users?.some?.(u => u.id === 'sam-rivera'));
  const creds = JSON.parse(fs.readFileSync(path.join(s.dir, 'passkeys.json'), 'utf8')).creds;
  assert.ok(!Object.values(creds).some(c => c.user === 'sam-rivera'));
  assert.equal((await s.signIn(sam.auth)).status, 401);
  assert.equal((await s.call('GET', '/api/me', undefined, sam.login)).status, 401);
  const next = await s.invite(admin, 'toolbox');
  assert.equal(next.status, 200, 'the seat is free again');
  assert.equal((await s.join(next.token, 'toolbox')).status, 200);
});

test("the admin's people answer is numbers and states: no ghost name, message, file or key", async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera');
  const r = await s.call('GET', '/api/admin/people', undefined, admin);
  assert.equal(r.status, 200);
  for (const junk of [...Object.values(JUNK), 'notes/plan.md']) assert.ok(!r.text.includes(junk), `the answer carried ${junk}`);
  const KEYS = ['id', 'name', 'color', 'role', 'state', 'until', 'tokensToday', 'tokensMonth', 'cap', 'created', 'lastActive'].sort();
  for (const p of r.body.people) {
    assert.deepEqual(Object.keys(p).sort(), KEYS);
    for (const k of ['tokensToday', 'tokensMonth', 'lastActive']) assert.equal(typeof p[k], 'number', k);
  }
  const sam = r.body.people.find(p => p.id === 'sam-rivera');
  assert.deepEqual([sam.state, sam.tokensToday, sam.tokensMonth], ['active', 1200, 1200], 'another month\'s day does not count');
  // The cap is Usage's own monthly cap.
  assert.equal((await s.call('POST', '/api/admin/usage/cap', { user: 'sam-rivera', daily: null, monthly: 500000 }, admin)).status, 200);
  assert.equal((await s.call('GET', '/api/admin/people', undefined, admin)).body.people.find(p => p.id === 'sam-rivera').cap, 500000);
});

test("a member reaches only their own space: anyone else's usage, space or login answers 404", async (t) => {
  const s = await spacesServer(t);
  const admin = (await s.firstAdmin()).login;
  const sam = (await s.join((await s.invite(admin, 'Sam Rivera')).token, 'Sam Rivera')).login;
  for (const [m, p, b] of [['GET', '/api/admin/people'], ['POST', '/api/admin/people/deactivate', { id: 'admin' }],
    ['POST', '/api/admin/people/delete', { id: 'admin', name: 'admin' }], ['POST', '/api/admin/people/reactivate', { id: 'admin' }],
    ['POST', '/api/admin/invites', { name: 'scratch' }], ['GET', '/api/admin/company-key'], ['GET', '/api/admin/users']])
    assert.equal((await s.call(m, p, b, sam)).status, 404, `${m} ${p}`);
  s.clearSpaces();
  await s.call('POST', '/api/space/login/start', { id: 'admin', user: 'admin' }, sam);
  await s.call('POST', '/api/space/login/code', { code: 'a#b', user: 'admin' }, sam);
  await s.call('GET', '/api/space/login/status?user=admin&id=admin', undefined, sam);
  await s.call('GET', '/api/me/space?user=admin', undefined, sam);
  const gated = s.spaces().filter(c => c.op === 'gate');
  assert.ok(gated.length >= 3);
  assert.deepEqual([...new Set(gated.map(c => c.id))], ['sam-rivera'], 'every gate call was their own');
  assert.equal((await s.call('POST', '/api/space/login/start', {})).status, 401, 'and nobody signed out reaches any');
});

test('behind the proxy: the sign-in limit counts the address Caddy saw, and only when told to trust it', async (t) => {
  const trusted = await spacesServer(t, { env: { GFW_TRUST_PROXY: '1' } });
  const bad = (s, ip) => s.call('POST', '/api/passkey/signin', { credential: { id: 'x' } }, '', { 'X-Forwarded-For': `198.51.100.9, ${ip}` });
  await Promise.all(Array.from({ length: 20 }, () => bad(trusted, '203.0.113.7')));
  assert.equal((await bad(trusted, '203.0.113.7')).status, 429);
  assert.equal((await bad(trusted, '203.0.113.8')).status, 401, 'another person behind the same proxy still gets in');

  const plain = await spacesServer(t, { origin: 'http://localhost:8790' });
  await Promise.all(Array.from({ length: 20 }, () => bad(plain, '203.0.113.7')));
  assert.equal((await bad(plain, '203.0.113.8')).status, 429, 'untrusted, the header is ignored and the socket counts');
  // http origin: no Secure (the browser would drop it); the origin's host is one this server answers.
  const first = await plain.firstAdmin();
  assert.ok(!/Secure/.test(first.cookie));
  const status = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: trusted.port, path: '/api/health', headers: { Host: 'ghosts.acme.example' } },
    (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(status, 200);

  const req = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  assert.equal(clientIp(req('127.0.0.1', '1.2.3.4, 203.0.113.7'), { trust: true }), '203.0.113.7');
  assert.equal(clientIp(req('::1', '203.0.113.7'), { trust: true }), '203.0.113.7');
  assert.equal(clientIp(req('100.64.0.9', '203.0.113.7'), { trust: true }), '100.64.0.9', 'not from loopback: not the proxy');
  assert.equal(clientIp(req('127.0.0.1', '203.0.113.7'), { trust: false }), '127.0.0.1');
  assert.equal(clientIp(req('127.0.0.1', 'not-an-address'), { trust: true }), '127.0.0.1');
});

test('user ids are space ids: at most 32 characters, unique, from any name', () => {
  const taken = new Set(['sam-rivera']);
  assert.equal(spaceId('Sam Rivera', taken), 'sam-rivera-2');
  const long = spaceId('A very long name that goes on well past thirty two characters', new Set());
  assert.ok(long.length <= 32 && ID_RE.test(long), long);
  const t2 = new Set([long]);
  const second = spaceId('A very long name that goes on well past thirty two characters', t2);
  assert.ok(second.length <= 32 && ID_RE.test(second) && second !== long && second.endsWith('-2'), second);
  assert.equal(spaceId('———', new Set()), 'person');
  assert.ok(ID_RE.test(spaceId('Ñandú Ölçer', new Set())));
});

test('usage numbers: UTC days, this month only, and nothing but numbers', () => {
  const now = Date.UTC(2026, 11, 5, 12) / 1000;
  const n = usageNumbers({ days: { '2026-12-05': 10, '2026-12-01': 5, '2026-11-30': 1000, bogus: 7, '2026-12-02': -3 }, lastTurnAt: now - 5, ghost: 'x' }, now);
  assert.deepEqual(n, { tokensToday: 10, tokensMonth: 15, lastTurnAt: now - 5 });
  assert.deepEqual(usageNumbers(null, now), { tokensToday: 0, tokensMonth: 0, lastTurnAt: null });
});

// ── in-process: the clock is the row's ──────────────────────────────────────────────────────
function unit(t, { days = 30 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-people-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = Date.UTC(2026, 11, 1) ;
  const clock = () => now;
  const store = createUsers(root);
  const seq = [];
  const spaces = createSpacesFake({ clock });
  for (const op of ['stop', 'archive', 'remove']) { const f = spaces[op]; spaces[op] = async (id) => { seq.push([op, store.find(id)?.disabled ?? null]); return f(id); }; }
  const audit = [];
  const httpErr = (status, text) => Object.assign(new Error(text), { status });
  const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(path.join(root, n), 'utf8')); } catch { return d; } };
  const writeJson = (n, v) => fs.writeFileSync(path.join(root, n), JSON.stringify(v));
  const license = createLicense({ dir: root, users: () => store.list, readJson, writeJson, audit: (r) => audit.push(r), httpErr, clock: () => new Date(now) });
  // Enough of a request for route() in process: `as` is who is signed in, and send() keeps the answer.
  let as = null;
  const people = createPeople({ dir: root, store, spaces, clock, audit: (r) => audit.push(r), license, origin: ORIGIN, retentionDays: days,
    dropLogins: (id) => seq.push(['dropLogins', store.find(id)?.disabled ?? null]), httpErr, readJson, writeJson,
    whoIs: () => (as ? { user: as } : null), asUser: () => {}, body: async () => ({}), send: (res, status, json) => { res.status = status; res.json = json; } });
  const get = async (user, p) => { as = user; const res = {}; await people.route({ method: 'GET', headers: {} }, res, new URL(p, ORIGIN), { ip: '127.0.0.1' }); return res; };
  const add = async (id, role = 'member') => {
    const u = { id, name: id, ...hashPw('x'), role, projects: {}, disabled: false, created: now / 1000 };
    store.list.push(u); store.save(); await spaces.create(id);
    fs.writeFileSync(path.join(root, 'passkeys.json'), JSON.stringify({ creds: { ...(readJson('passkeys.json', {}).creds || {}), [`cred-${id}`]: { user: id } } }));
    return u;
  };
  return { root, store, spaces, seq, audit, people, add, get, tick: (d) => { now += d * DAY * 1000; }, secs: (n) => { now += n * 1000; }, readJson };
}

test('deactivate goes in order: disabled, logins dropped, then stop, then archive', async (t) => {
  const u = unit(t);
  const admin = await u.add('admin', 'admin'), sam = await u.add('sam-rivera');
  await u.people.deactivate(admin, sam);
  assert.deepEqual(u.seq, [['dropLogins', true], ['stop', true], ['archive', true]]);
  assert.equal(sam.disabled, true);
});

test("the setting-up screen starts a live person's stopped space, at most every 30 seconds; never a deactivated one", async (t) => {
  const u = unit(t);
  const admin = await u.add('admin', 'admin'), sam = await u.add('sam-rivera'), lee = await u.add('toolbox');
  const starts = () => u.spaces.calls.filter(c => c.op === 'start').map(c => c.id);
  await u.spaces.stop('sam-rivera');
  let r = await u.get(sam, '/api/me/space');
  assert.deepEqual([r.status, r.json.state, r.json.ai], [200, 'active', 'own'], 'started, and the AI mode said');
  assert.deepEqual(starts(), ['sam-rivera']);
  await u.spaces.stop('sam-rivera');
  u.secs(10);
  r = await u.get(sam, '/api/me/space');
  assert.equal(r.json.state, 'stopped', 'within 30 seconds of the last try it is only reported');
  assert.deepEqual(starts(), ['sam-rivera']);
  u.secs(25);
  r = await u.get(sam, '/api/me/space');
  assert.equal(r.json.state, 'active');
  assert.deepEqual(starts(), ['sam-rivera', 'sam-rivera']);
  // Deactivated: stopped and archived on purpose, and it stays that way.
  await u.people.deactivate(admin, lee);
  u.secs(60);
  r = await u.get(lee, '/api/me/space');
  assert.equal(r.json.state, 'deactivated');
  assert.deepEqual(starts(), ['sam-rivera', 'sam-rivera'], 'a deactivated space is not started');
});

test('retention: day 29 keeps, day 31 removes, one audit row', async (t) => {
  const u = unit(t);
  const admin = await u.add('admin', 'admin'), sam = await u.add('sam-rivera');
  await u.add('toolbox');
  await u.people.deactivate(admin, sam);
  // An archived space whose account is NOT disabled is never swept: only a deactivation starts the clock.
  await u.spaces.archive('toolbox');
  u.seq.length = 0;

  u.tick(29);
  assert.deepEqual(await u.people.sweep(), []);
  assert.ok(u.store.find('sam-rivera'));
  assert.ok(!u.seq.some(([op]) => op === 'remove'));

  u.tick(2);                                                     // day 31
  assert.deepEqual(await u.people.sweep(), ['sam-rivera']);
  assert.deepEqual(u.seq.filter(([op]) => op !== 'dropLogins'), [['remove', true]]);
  assert.equal(u.store.find('sam-rivera'), null);
  assert.ok(!Object.values(u.readJson('passkeys.json', {}).creds).some(c => c.user === 'sam-rivera'));
  assert.ok(u.store.find('toolbox'), 'an active account is not swept');
  const rows = u.audit.filter(r => r.verb === 'retention_remove');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].user, rows[0].subject, rows[0].result], ['system', 'sam-rivera', 'ran']);

  assert.deepEqual(await u.people.sweep(), [], 'and the next sweep has nothing to do');
  assert.equal(u.audit.filter(r => r.verb === 'retention_remove').length, 1);
});

test('retention follows GFW_RETENTION_DAYS, and reactivation past the window is refused', async (t) => {
  const u = unit(t, { days: 7 });
  const admin = await u.add('admin', 'admin'), sam = await u.add('sam-rivera');
  await u.people.deactivate(admin, sam);
  u.tick(6);
  assert.deepEqual(await u.people.sweep(), []);
  u.tick(1.01);
  await assert.rejects(u.people.reactivate(admin, sam), /already gone/);
  assert.deepEqual(await u.people.sweep(), ['sam-rivera']);
});
