// "I have no computer": what the phone app asks this server and what it answers
// (server/app-door.mjs, docs/ghosts-team.md §5). The real server and the real door of the relay
// (ee/relay/door.mjs) over its unix socket; the space's gate is the fake's, and a row pairs a phone
// by writing it into the space's list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { createAppDoor } from '../server/app-door.mjs';
import { spacesServer, atEnd, filesUnder } from './helpers/spaces-rig.mjs';
import { createDoor, listen } from '../../relay/door.mjs';
import * as RS from '../../relay/store.mjs';
import { parseJoinCode } from '../../../lib/relay/join-code.mjs';
import { authenticator } from './helpers/webauthn-soft.mjs';

const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const RELAY = 'https://relay.acme.example/relay', TOKEN = 'ab'.repeat(32);
const claimOf = () => crypto.randomBytes(32).toString('base64url');

async function rig(t, { env = {}, root = null, door = true } = {}) {
  const base = root || fs.mkdtempSync('/tmp/gfw-app-');            // short: a unix socket's path may have 104 bytes
  const relay = path.join(base, 'relay'), sock = path.join(base, 'd.sock'), tok = path.join(base, 'tok'), file = path.join(base, 'gate.json');
  fs.mkdirSync(relay, { recursive: true }); fs.writeFileSync(tok, TOKEN);
  if (!fs.existsSync(file)) fs.writeFileSync(file, '{}');
  let srv = null;
  const openDoor = async () => { srv = createDoor({ data: relay, url: RELAY, client: 'https://connect.acme.example', token: TOKEN }); await listen(srv, sock); };
  const shutDoor = () => new Promise((r) => { if (!srv) return r(); srv.close(r); srv.closeAllConnections(); srv = null; });
  if (door) await openDoor();
  if (!root) atEnd(t, () => fs.rmSync(base, { recursive: true, force: true }));
  atEnd(t, shutDoor);
  const s = await spacesServer(t, { root: base, env: { GFW_RELAY_SOCKET: sock, GFW_RELAY_TOKEN_FILE: tok, TEST_RELAY_FILE: file, ...env } });
  const gate = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (g) => { fs.writeFileSync(`${file}.t`, JSON.stringify(g)); fs.renameSync(`${file}.t`, file); };
  const setGate = (id, o) => { const g = gate(); g[id] = Object.assign(g[id] || { joined: false, machine: null, up: false, phones: [], links: [] }, o); write(g); };
  const pair = (id, phone) => { const g = gate(); g[id].phones.push({ id: phone, name: phone, paired: true }); write(g); };
  const app = (verb, b) => s.call('POST', `/api/app/${verb}`, { v: 1, ...b });
  const users = () => { try { return JSON.parse(fs.readFileSync(path.join(s.dir, 'users.json'), 'utf8')).users; } catch { return []; } };
  const claims = () => { try { return JSON.parse(fs.readFileSync(path.join(s.dir, 'claims.json'), 'utf8')).claims; } catch { return []; } };
  const code = async (...a) => { const r = await s.cli('make-code', 'Sam', ...a); assert.equal(r.code, 0, r.stderr); return r.stdout.trim().split('\n')[1]; };
  // Until the app would have its link: what a phone does, asking again.
  const start = async (b) => { for (let i = 0; i < 40; i++) { const r = await app('start', b); if (r.status !== 202) return r; await new Promise((x) => setTimeout(x, 30)); } throw new Error('never ready'); };
  const until = async (what, fn) => { for (let i = 0; i < 250; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); } assert.fail(`waited 10 s for ${what}`); };
  return { ...s, base, relay, gate, setGate, pair, app, start, users, claims, code, until, openDoor, shutDoor, relayDb: () => RS.readDb(relay) };
}

test('a code and a name: the space is made, joins the relay by an invite of its own, and one link comes back', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  const first = await r.app('start', { code, name: 'Ana María', lang: 'es', claim });
  assert.deepEqual([first.status, first.body.state, first.body.again], [202, 'making', 3]);
  const done = await r.start({ code, name: 'Ana María', lang: 'es', claim });
  assert.deepEqual([done.status, done.body.state, done.body.name, done.body.back], [200, 'ready', 'Ana María', false], done.text);
  assert.equal(done.body.link, r.gate()['ana-maria'].links.at(-1).link);
  assert.ok(done.body.until > Date.now() / 1000 + 200);
  const u = r.users().at(-1);
  assert.deepEqual([u.id, u.name, u.role, u.passkey, u.lang, u.machine], ['ana-maria', 'Ana María', 'member', false, 'es', 'm-ana-maria'.padEnd(22, '0')]);
  const j = parseJoinCode(r.gate()['ana-maria'].joinedWith);
  assert.equal(j.url, RELAY);
  const inv = r.relayDb().invites;
  assert.deepEqual([inv.length, inv[0].hash, inv[0].label], [1, RS.inviteHash(j.invite), 'space-ana-maria'], 'one invite, and it is the relay\'s own');
  assert.ok(Date.parse(inv[0].expires) - Date.now() < 16 * 60 * 1000);
});

test('an app of another version is told first, whatever else it sends, and nothing is spent', async (t) => {
  const r = await rig(t), code = await r.code();
  for (const v of [undefined, 0, 2, '1', null]) for (const verb of ['start', 'state', 'restart', 'delete']) {
    const x = await r.call('POST', `/api/app/${verb}`, { v, code, name: 'Ana', claim: 'short' });
    assert.deepEqual([x.status, x.body.why], [426, 'update'], `${verb} with v ${v}`);
  }
  assert.equal(r.users().length, 0);
  assert.equal((await r.start({ code, name: 'Ana', claim: claimOf() })).status, 200, 'and the code is still good');
  const x = await r.app('start', { code, name: 'Ana', claim: 'short' });
  assert.deepEqual([x.status, x.body.why], [400, 'claim']);
});

test('the same phone asks again and again: one account, one place, a new link each time, and never the code twice', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code('--people', '2');
  await Promise.all(Array.from({ length: 6 }, () => r.app('start', { code, name: 'Ana', claim })));
  const a = await r.start({ code, name: 'Ana', claim }), b = await r.start({ claim });
  assert.equal(r.users().length, 1);
  assert.notEqual(a.body.link, b.body.link);
  assert.equal(b.status, 200, 'a known phone needs neither its code nor its name');
  const c = await r.start({ code, name: 'Ben', claim: claimOf() });
  assert.deepEqual([c.status, c.body.name], [200, 'Ben'], 'the second place was still there');
});

test('every refusal says which it is, and takes nothing', async (t) => {
  const r = await rig(t);
  const say = async (b) => { const x = await r.app('start', { name: 'Ana', claim: claimOf(), ...b }); return [x.status, x.body.why]; };
  const code = await r.code();
  assert.deepEqual(await say({ code: 'GP7CXWRD4R' }), [404, 'code']);
  assert.deepEqual(await say({}), [404, 'code']);
  assert.deepEqual(await say({ code, name: ' ' }), [400, 'name']);
  assert.equal(r.users().length, 0);
  assert.equal((await r.start({ code, name: 'Ana', claim: claimOf() })).status, 200, 'no name cost no place');
  assert.deepEqual(await say({ code }), [409, 'used']);
  const id = JSON.parse(fs.readFileSync(path.join(r.dir, 'codes.json'), 'utf8')).codes;
  const two = await r.code(), rows = JSON.parse(fs.readFileSync(path.join(r.dir, 'codes.json'), 'utf8')).codes;
  await r.cli('code-off', rows.find((c) => !id.some((o) => o.id === c.id)).id);
  assert.deepEqual(await say({ code: two }), [410, 'off']);
  const three = await r.code();
  r.advance(8 * DAY);
  assert.deepEqual(await say({ code: three }), [410, 'expired']);
});

test('a full server takes no place; wrong codes from the app and from the page are one count', async (t) => {
  const r = await rig(t, { env: { GFW_MAX_PEOPLE: '1' } }), code = await r.code('--people', '2');
  assert.equal((await r.start({ code, name: 'Ana', claim: claimOf() })).status, 200);
  const no = await r.app('start', { code, name: 'Ben', claim: claimOf() });
  assert.deepEqual([no.status, no.body.why], [503, 'full']);
  for (let i = 0; i < 5; i++) { await r.app('start', { code: 'GP7CXWRD4R', name: 'x', claim: claimOf() }); await r.call('POST', '/api/code/look', { code: 'GP7CXWRD4R' }); }
  const shut = await r.app('start', { code, name: 'Ben', claim: claimOf() });
  assert.deepEqual([shut.status, shut.body.why, shut.body.wait > 0], [429, 'limited', true]);
});

test('a known phone is not held up by the wrong codes of others', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  assert.equal((await r.start({ code, name: 'Ana', claim })).status, 200);
  for (let i = 0; i < 11; i++) await r.app('start', { code: 'GP7CXWRD4R', name: 'x', claim: claimOf() });
  // With its code again, as the app sends every call: it is known by its claim, so the code is not even looked at.
  assert.equal((await r.start({ code, name: 'Ana', claim })).status, 200);
  assert.equal((await r.app('state', { claim })).body.state, 'ready');
});

test('ready is said only when the space is on the relay, and a space that never comes is said to have failed', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  r.setGate('ana', { slow: true });
  for (let i = 0; i < 4; i++) assert.equal((await r.app('start', { code, name: 'Ana', claim })).status, 202, 'joined, but its link is not up');
  assert.equal((await r.app('state', { claim })).body.state, 'making');
  // Asked all the while, as an app in front does.
  for (let m = 1; m <= 4; m++) { r.advance(m * 50000); await r.app('state', { claim }); }
  const no = await r.app('start', { claim });
  assert.deepEqual([no.status, no.body.why], [502, 'space']);
  assert.equal((await r.app('state', { claim })).body.state, 'failed');
  assert.equal(r.log().split('the space of ana is not up').length - 1, 1, 'whoever runs the server finds why, once');
  assert.match(r.log(), /ana is not up after \d+ s: its link to the relay is not up/);
  r.setGate('ana', { up: true });
  assert.equal((await r.start({ claim })).status, 200, 'the same claim, once it is up');
});

test('the relay\'s door is down: the place is kept, and the same phone goes on when it is back', async (t) => {
  const r = await rig(t, { door: false }), claim = claimOf(), code = await r.code();
  assert.equal((await r.app('start', { code, name: 'Ana', claim })).status, 202);
  assert.equal(r.users().length, 1);
  for (let i = 0; i < 4; i++) await r.app('start', { claim });
  assert.equal(r.log().split('no invite for ana').length - 1, 1, 'and it is tried every ten seconds, not on every call');
  await r.openDoor(); r.advance(11000);
  assert.equal((await r.start({ claim })).status, 200);
});

test('an hour after its phone paired a claim gives no more links; until then the new pairing takes the old one\'s place', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  await r.start({ code, name: 'Ana', claim });
  r.pair('ana', 'p1');
  await r.until('the server to see the phone', () => r.claims()[0].phone === 'p1');
  assert.equal((await r.start({ claim })).status, 200, 'its last answer may have been lost');
  r.pair('ana', 'p2');
  await r.until('the first to be out', () => (r.gate().ana.out || []).includes('p1'));
  assert.deepEqual(r.gate().ana.phones.map((p) => p.id), ['p2']);
  r.advance(HOUR + 5000);
  const no = await r.app('start', { claim });
  assert.deepEqual([no.status, no.body.why], [409, 'paired']);
  assert.equal((await r.app('state', { claim })).body.state, 'ready', 'but it can still ask how its space is');
});

test('state: waking for a space that slept, off for a closed account, gone for a claim nobody knows', async (t) => {
  const sleep = path.join('/tmp', `gfw-sleep-${process.pid}`);
  t.after(() => fs.rmSync(sleep, { force: true }));
  const r = await rig(t, { env: { TEST_SPACES_FAIL_FILE: sleep } }), claim = claimOf(), code = await r.code(), boss = await r.firstAdmin('boss');
  const state = async () => (await r.app('state', { claim })).body.state;
  assert.equal(await state(), 'gone');
  await r.start({ code, name: 'Ana', claim });
  r.pair('ana', 'p1');
  await r.until('the phone', () => r.claims()[0].paired);
  r.setGate('ana', { up: false });
  assert.equal(await state(), 'waking');
  r.setGate('ana', { up: true });
  assert.equal(await state(), 'ready');
  // Asleep: asking is what wakes it.
  r.advance(11000); r.clearSpaces(); fs.writeFileSync(sleep, 'sleep ana');
  assert.equal(await state(), 'waking');
  assert.equal(await state(), 'ready');
  assert.deepEqual(r.spaces().filter((x) => x.op === 'start').map((x) => x.id), ['ana']);
  assert.equal((await r.call('POST', '/api/admin/people/deactivate', { id: 'ana' }, boss.login)).status, 200);
  r.clearSpaces();
  assert.equal(await state(), 'off');
  const no = await r.app('start', { claim });
  assert.deepEqual([no.status, no.body.why], [410, 'off']);
  assert.deepEqual(r.spaces().filter((x) => x.op === 'start' || x.op === 'create'), [], 'asking never starts what an admin stopped');
});

test('deleting: the space, the account and its place on the relay go; a repeat hears the same for 30 days', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  await r.start({ code, name: 'Ana', claim });
  RS.updateDb(r.relay, (db) => { db.machines['m-ana'.padEnd(22, '0')] = { pub: 'x'.repeat(43), label: 'space-ana' }; });
  const not = await r.app('delete', { claim });
  assert.deepEqual([not.status, not.body.why, r.users().length], [400, 'confirm', 1]);
  const done = await r.app('delete', { claim, confirm: true });
  assert.deepEqual([done.status, done.body.state], [200, 'deleted'], done.text);
  assert.equal(r.users().length, 0);
  assert.ok(r.spaces().some((x) => x.op === 'remove' && x.id === 'ana'));
  await r.until('the relay to forget it', () => !Object.keys(r.relayDb().machines).length);
  assert.deepEqual(Object.keys(r.claims()[0]).sort(), ['gone', 'hash'], 'nothing of whose it was');
  assert.equal((await r.app('delete', { claim, confirm: true })).body.state, 'deleted');
  assert.equal((await r.app('state', { claim })).body.state, 'gone');
  assert.equal((await r.app('delete', { claim: claimOf(), confirm: true })).body.state, 'gone', 'a claim nobody knows');
});

test('a space that cannot be removed: the account is still there, and the next try does it', async (t) => {
  const r = await rig(t, { env: { TEST_SPACES_FAIL_FILE: path.join('/tmp', `gfw-fail-${process.pid}`) } }), claim = claimOf(), code = await r.code();
  const flag = path.join('/tmp', `gfw-fail-${process.pid}`);
  t.after(() => fs.rmSync(flag, { force: true }));
  await r.start({ code, name: 'Ana', claim });
  fs.writeFileSync(flag, 'remove');
  const no = await r.app('delete', { claim, confirm: true });
  assert.deepEqual([no.status, no.body.why, r.users().length], [502, 'space', 1]);
  fs.writeFileSync(flag, '');
  assert.equal((await r.app('delete', { claim, confirm: true })).body.state, 'deleted');
});

test('restart my space: by the phone whose space it is, asked once more before, and once in ten minutes', async (t) => {
  const flag = path.join('/tmp', `gfw-again-${process.pid}`);
  t.after(() => fs.rmSync(flag, { force: true }));
  const r = await rig(t, { env: { TEST_SPACES_FAIL_FILE: flag } }), claim = claimOf(), other = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim }); await r.start({ code: await r.code(), name: 'Ben', claim: other });
  const did = () => r.spaces().filter((c) => ['stop', 'start', 'archive', 'remove'].includes(c.op)).map((c) => `${c.op} ${c.id}`);
  r.clearSpaces();
  const ask = async (b) => { const x = await r.app('restart', b); return [x.status, x.body]; };
  assert.deepEqual(await ask({ claim }), [400, { ok: false, why: 'confirm' }]);
  assert.deepEqual(await ask({ claim: claimOf(), confirm: true, id: 'ana', name: 'Ana' }), [410, { ok: false, why: 'gone' }], 'a phone nobody knows, whatever it names');
  assert.deepEqual(did(), []);
  assert.deepEqual(await ask({ claim, confirm: true, id: 'ben' }), [202, { ok: true, state: 'waking', restarting: true, again: 3 }]);
  await r.until('the start', () => did().length === 2);
  assert.deepEqual(did(), ['stop ana', 'start ana']);
  assert.deepEqual((await r.app('state', { claim })).body, { ok: true, state: 'ready', again: 3 });
  const [no, why] = await ask({ claim, confirm: true });
  assert.deepEqual([no, why.why, why.wait > 500], [429, 'limited', true]);
  // Dead: it is refused with 503, and the phone hears that it is being restarted, for five minutes.
  fs.writeFileSync(flag, 'stuck ben');
  assert.equal((await r.app('state', { claim: other })).body.stuck, true);
  assert.deepEqual((await ask({ claim: other, confirm: true }))[1], { ok: true, state: 'waking', restarting: true, again: 3 });
  assert.deepEqual((await r.app('state', { claim: other })).body, { ok: true, state: 'waking', restarting: true, again: 3 });
  assert.deepEqual([(await r.app('start', { claim: other })).status], [202], 'nor does the other question call it failed');
  r.advance(301000);
  assert.deepEqual((await r.app('state', { claim: other })).body, { ok: true, state: 'failed', stuck: true, again: 30 });
  fs.writeFileSync(flag, '');
  assert.equal((await r.app('state', { claim: other })).body.state, 'ready');
  assert.deepEqual(r.activity().filter((a) => a.verb === 'space_restart').map((a) => [a.user, a.result]), [['ana', 'ran'], ['ben', 'ran']]);
  // It could not be asked for: said, and it does not cost the ten minutes.
  r.advance(1000000); fs.writeFileSync(flag, 'stop');
  assert.deepEqual(await ask({ claim, confirm: true }), [502, { ok: false, why: 'space' }]);
});

test('a space whose sandbox is dead: failed and stuck at once, never waking, and a deletion is not called done', async (t) => {
  const flag = path.join('/tmp', `gfw-stuck-${process.pid}`);
  t.after(() => fs.rmSync(flag, { force: true }));
  const r = await rig(t, { env: { TEST_SPACES_FAIL_FILE: flag } }), claim = claimOf(), code = await r.code();
  await r.start({ code, name: 'Ana', claim });
  const was = r.gate().ana.links.length;
  r.advance(11000); r.clearSpaces(); fs.writeFileSync(flag, 'stuck ana');
  assert.deepEqual((await r.app('state', { claim })).body, { ok: true, state: 'failed', stuck: true, again: 30 });
  const again = await r.app('start', { claim }), no = await r.app('delete', { claim, confirm: true });
  assert.deepEqual([again.status, again.body], [502, { ok: false, why: 'space', stuck: true }]);
  assert.deepEqual([no.status, no.body, r.users().length], [502, { ok: false, why: 'space', stuck: true }, 1]);
  // The server's own timer goes on too: it looks whether the phone with the open link has paired. It asks how the
  // space stands, by itself and more than once, and then asks the space nothing.
  const asked = r.spaces().length;
  await r.until('the timer to look', () => r.spaces().length >= asked + 3);
  assert.deepEqual([[...new Set(r.spaces().map((x) => x.op))], r.gate().ana.links.length], [['status'], was], 'nothing is asked of the space itself');
  // A failure of another kind does not say it.
  fs.writeFileSync(flag, 'remove');
  assert.deepEqual((await r.app('delete', { claim, confirm: true })).body, { ok: false, why: 'space' });
  fs.writeFileSync(flag, '');
  assert.equal((await r.app('state', { claim })).body.state, 'ready');
  assert.equal((await r.app('delete', { claim, confirm: true })).body.state, 'deleted');
});

test('nobody paired in a day: the space goes and the place is free; a paired one stays', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), code = await r.code('--people', '2');
  await r.start({ code, name: 'Ana', claim: a });
  await r.start({ code, name: 'Ben', claim: b });
  r.pair('ben', 'p1');
  await r.until('Ben\'s phone', () => r.claims().find((c) => c.user === 'ben')?.paired);
  assert.equal((await r.app('start', { code, name: 'Cam', claim: claimOf() })).body.why, 'used');
  r.advance(DAY + 60000);
  r.child.kill('SIGTERM'); await new Promise((x) => r.child.once('exit', x)); await r.shutDoor();
  // Started again a day later: the sweep runs five seconds after a start.
  const s = await rig(t, { root: r.base });
  s.advance(DAY + 60000);
  await s.until('the sweep', () => s.users().length === 1);
  assert.deepEqual(s.users().map((u) => u.id), ['ben']);
  assert.equal((await s.app('start', { code, name: 'Cam', claim: claimOf() })).status, 202, 'the place Ana left');
});

// Passkey sign-up in a browser with a code, up to the end.
const look = (r, code) => r.call('POST', '/api/code/look', { code });
async function door(r, code, name, found = null) {
  const auth = authenticator(), l = found || await look(r, code);
  if (l.status !== 200) return l;
  const o = await r.call('POST', '/api/code/options', { ticket: l.body.ticket, name });
  if (o.status !== 200) return o;
  const f = await r.call('POST', '/api/code/finish', { ticket: l.body.ticket, name, credential: auth.create(o.body.options, { origin: 'https://ghosts.acme.example' }) });
  return { ...f, auth, look: l, login: f.cookie?.split(';')[0] };
}

test('a lost phone: a code for that person pairs a new one with the same space, and only then is everything before it out', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'old'); await r.until('the old phone', () => r.claims()[0].paired);
  // Ana has a browser too: a passkey, by a code of the same kind.
  const own = (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code;
  const web = await door(r, own);
  assert.deepEqual([web.status, web.look.body.back, web.body.user.id], [200, 'Ana', 'ana'], web.text);
  await r.until('the browser to have put the phone out', () => (r.gate().ana.out || []).includes('old'));
  assert.equal((await r.app('state', { claim: a })).body.state, 'new-phone');
  // Then the browser is lost, and she comes back in the app.
  const made = await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login);
  assert.equal(made.body.made.label, 'Ana');
  const back = await r.start({ code: made.body.code, claim: b });
  assert.deepEqual([back.status, back.body.back, back.body.name, r.users().length], [200, true, 'Ana', 2], back.text);
  assert.equal((await r.call('GET', '/api/me/space', undefined, web.login)).status, 200, 'not out before the new phone is in');
  const early = await r.app('delete', { claim: b, confirm: true });
  assert.deepEqual([early.status, early.body.why], [409, 'not-paired'], 'nor any power over the account');
  r.pair('ana', 'new'); await r.until('the new phone', () => r.claims().some((c) => c.phone === 'new'));
  assert.equal((await r.call('GET', '/api/me/space', undefined, web.login)).status, 401, 'the browser\'s sign-in is over');
  assert.equal((await r.signIn(web.auth)).status, 401, 'and its passkey');
  assert.deepEqual(r.gate().ana.phones.map((p) => p.id), ['new']);
  const again = await r.app('start', { code: made.body.code, claim: claimOf() });
  assert.deepEqual([again.status, again.body.why], [409, 'used']);
  assert.equal((await r.call('GET', '/api/me/space', undefined, boss.login)).status, 200, 'nobody else was touched');
  // And once more, from the app to the app: the phone before it is good for nothing.
  const c = claimOf(), third = (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code;
  await r.start({ code: third, claim: c });
  assert.equal((await r.app('state', { claim: b })).body.state, 'ready', 'still the phone in use');
  r.pair('ana', 'third'); await r.until('the third phone', () => r.claims().some((x) => x.phone === 'third'));
  assert.equal((await r.app('state', { claim: b })).body.state, 'new-phone');
  for (const [verb, why] of [['start', 'paired'], ['delete', 'new-phone']]) {
    const x = await r.app(verb, { claim: b, confirm: true });
    assert.deepEqual([x.status, x.body.why], [409, why], verb);
  }
  await r.until('the second to be out', () => r.gate().ana.phones.map((p) => p.id).join() === 'third');
});

test('a browser beside the phone: a link from the app, fifteen minutes, once, and the phone stays', async (t) => {
  const r = await rig(t), claim = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim });
  const early = await r.app('browser', { claim });
  assert.deepEqual([early.status, early.body.why], [409, 'not-paired']);
  r.pair('ana', 'p1'); await r.until('the phone', () => r.claims()[0].paired);
  const ask = async () => { const x = await r.app('browser', { claim }); assert.equal(x.status, 200, x.text); assert.match(x.body.url, /^https:\/\/ghosts\.acme\.example\/code#[A-Z0-9]{5}-[A-Z0-9]{5}$/); assert.ok(x.body.left > 890 && x.body.left <= 900); return x.body.url.split('#')[1]; };
  const first = await ask(), second = await ask();
  assert.equal((await door(r, first)).body.why, 'code', 'the one before it ended');
  const web = await door(r, second);
  assert.deepEqual([web.status, web.look.body.back, web.look.body.adds, web.body.user.id], [200, 'Ana', true, 'ana'], web.text);
  assert.equal((await door(r, second)).body.why, 'used');
  assert.equal((await r.signIn(web.auth)).status, 200, 'its passkey signs in');
  assert.equal((await r.app('state', { claim })).body.state, 'ready');
  assert.deepEqual([r.gate().ana.phones.map((p) => p.id), r.gate().ana.out], [['p1'], undefined], 'the phone is still in');
  const third = await ask();
  r.advance(15 * 60 * 1000 + 5000);
  assert.equal((await door(r, third)).body.why, 'expired');
  const none = await r.app('browser', { claim: claimOf() });
  assert.deepEqual([none.status, none.body.why], [410, 'gone']);
  // An admin does not see these: they are the person's own, and last minutes.
  const boss = await r.firstAdmin('boss');
  assert.equal((await r.call('GET', '/api/admin/people', undefined, boss.login)).body.codes.length, 1);
  let last; for (let i = 0; i < 9; i++) last = await r.app('browser', { claim });
  assert.deepEqual([last.status, last.body.why, last.body.wait > 0], [429, 'limited', true]);
});

test('the phone app from the browser\'s Settings: a new phone takes the old one\'s place, the browser stays', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'p1'); await r.until('the phone', () => r.claims()[0].paired);
  const web = await door(r, (await r.app('browser', { claim: a })).body.url.split('#')[1]);
  const got = await r.call('POST', '/api/me/app-code', {}, web.login);
  assert.equal(got.status, 200, got.text); assert.match(got.body.code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  const back = await r.start({ code: got.body.code, claim: b });
  assert.deepEqual([back.status, back.body.back, back.body.name, r.users().length], [200, true, 'Ana', 1], back.text);
  r.pair('ana', 'p2'); await r.until('the second phone', () => r.claims().some((c) => c.phone === 'p2'));
  await r.until('the first to be out', () => r.gate().ana.phones.map((p) => p.id).join() === 'p2');
  assert.equal((await r.app('state', { claim: a })).body.state, 'new-phone');
  assert.equal((await r.call('GET', '/api/me/space', undefined, web.login)).status, 200, 'the browser is still in');
  assert.equal((await r.signIn(web.auth)).status, 200, 'and so is its passkey');
  assert.equal((await r.call('POST', '/api/me/app-code', {})).status, 401);
});

// Whoever has the lost phone can ask for links as fast as its owner can ask for help. What it was given
// before and what it is being given at that very moment are over together with it.
const asked = async (r, claim) => { const x = await r.app('browser', { claim }); assert.equal(x.status, 200, x.text); return x.body.url.split('#')[1]; };
test('a lost phone goes out with every link it asked for: the owner\'s code used in the app', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'lost'); await r.until('the phone', () => r.claims()[0].paired);
  const web = await door(r, await asked(r, a));
  const open = await look(r, await asked(r, a)), link = await asked(r, a);
  await r.start({ code: (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code, claim: b });
  r.pair('ana', 'new'); await r.until('the new phone', () => r.claims().some((c) => c.phone === 'new'));
  assert.equal((await door(r, link)).status, 404, 'a link nobody opened yet');
  const shut = await door(r, null, undefined, open);
  assert.deepEqual([shut.status, shut.body.why], [410, 'ended'], 'one whose page was open already, and it is not told to type it again');
  assert.match(shut.body.text, /has ended/);
  assert.equal((await r.call('GET', '/api/me/space', undefined, web.login)).status, 401, 'the browser it had let in');
  assert.equal((await r.signIn(web.auth)).status, 401);
  assert.equal((await door(r, await asked(r, b))).status, 200, 'the new phone asks for its own');
});
test('a lost phone goes out with every link it asked for: the owner\'s code used in a browser, while the phone goes on asking', async (t) => {
  const r = await rig(t), a = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'lost'); r.pair('ana', 'tablet'); await r.until('the phone', () => r.claims()[0].paired);
  const link = await asked(r, a), code = (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code;
  let on = true; const got = [];
  const asking = (async () => { while (on) got.push(...await Promise.all([1, 2].map(() => r.app('browser', { claim: a })))); })();
  const back = await door(r, code); on = false; await asking;
  assert.equal(back.status, 200, back.text);
  for (const x of [link, ...got.filter((y) => y.status === 200).map((y) => y.body.url.split('#')[1])]) assert.equal((await look(r, x)).status, 404, 'no link of the lost phone opens anything');
  assert.deepEqual([(await r.app('browser', { claim: a })).body.why, (await r.signIn(back.auth)).status], ['new-phone', 200]);
  await r.until('both to be out', () => r.gate().ana.phones.length === 0);
});
test('a lost phone that its person had paired from inside their space, never with a code, goes out as well, and at once', async (t) => {
  const r = await rig(t, { env: { TEST_APP_POLL_MS: '3000' } }), boss = await r.firstAdmin('boss');
  assert.equal((await door(r, await r.code(), 'Ana')).status, 200);
  r.setGate('ana', { joined: true, up: true }); r.pair('ana', 'lost');
  assert.equal((await door(r, (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code)).status, 200);
  // Not at the server's next look, which is three seconds away.
  await new Promise((x) => setTimeout(x, 700));
  assert.deepEqual(r.gate().ana.phones, []);
});
test('a lost phone whose space sleeps at that moment is put out when the space is back, with all the others', async (t) => {
  const r = await rig(t), a = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'lost'); await r.until('the phone', () => r.claims()[0].paired);
  r.pair('ana', 'tablet'); r.setGate('ana', { silent: true });
  const back = await door(r, (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code);
  assert.equal(back.status, 200, back.text);
  assert.equal((await r.app('state', { claim: a })).body.state, 'new-phone');
  r.setGate('ana', { silent: false });
  await r.until('both to be out', () => r.gate().ana.phones.length === 0);
  // From here on her phones are hers.
  r.pair('ana', 'next'); await new Promise((x) => setTimeout(x, 400));
  assert.deepEqual(r.gate().ana.phones.map((p) => p.id), ['next']);
});
// A phone reaches its space over the relay and asks this server nothing, so a space that starts with a
// lost phone still in it is open to that phone from its first second. Until the space has said that the
// phone is gone, the relay takes no link of it.
const M = 'm'.repeat(22), onRelay = (r, label = 'space-ana', id = M) => RS.updateDb(r.relay, (db) => { db.machines[id] = { pub: 'x'.repeat(43), label }; });
const held = (r, id = M) => !!r.relayDb().machines[id].held;
const lostAsleep = async (t) => {
  const r = await rig(t), a = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  onRelay(r); onRelay(r, 'laptop', 'n'.repeat(22));
  r.pair('ana', 'lost'); await r.until('the phone', () => r.claims()[0].paired);
  const back = async () => { const b = await door(r, (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code); assert.equal(b.status, 200, b.text); return b; };
  // At no moment is the link open with the phone still in: the phones are read last.
  const outThenOpen = () => r.until('the phone to be out and the link open', () => { const open = !held(r), n = r.gate().ana.phones.length; assert.ok(!open || !n, 'open with the lost phone in it'); return open; });
  return { r, boss, back, outThenOpen, as: (verb) => r.call('POST', `/api/admin/people/${verb}`, { id: 'ana' }, boss.login) };
};
test('a space that sleeps with a lost phone in it wakes to a relay that takes no link of it, until the phone is out', async (t) => {
  const { r, back, outThenOpen } = await lostAsleep(t);
  r.setGate('ana', { silent: true });
  await back();
  await r.until('the relay to be told', () => held(r));
  assert.equal(held(r, 'n'.repeat(22)), false, 'nobody else\'s');
  r.setGate('ana', { silent: false, stuck: true });
  await new Promise((x) => setTimeout(x, 400));
  assert.equal(held(r), true, 'it answers, and the phone is still in it');
  r.setGate('ana', { stuck: false });
  await outThenOpen();
});
test('an account closed with a lost phone still in its space: opened again, the phone goes before anybody can come in', async (t) => {
  const { r, back, outThenOpen, as } = await lostAsleep(t);
  // The relay's door is away, so the account is closed with nothing said to the relay yet.
  r.setGate('ana', { silent: true }); await r.shutDoor();
  await back();
  assert.equal((await as('deactivate')).status, 200);
  await new Promise((x) => setTimeout(x, 300));
  const starts = () => r.spaces().filter((c) => c.op === 'start').length, was = starts();
  const no = await as('reactivate');
  assert.equal(no.status, 502, no.text);
  assert.deepEqual([starts(), r.users().find((u) => u.id === 'ana').disabled], [was, true], 'not started, and still closed');
  await r.openDoor();
  assert.equal((await as('reactivate')).status, 200);
  assert.deepEqual([starts(), held(r)], [was + 1, true]);
  r.setGate('ana', { silent: false });
  await outThenOpen();
  // Written down after the relay has opened it, never before: a stop in between must leave a link to open.
  await r.until('nothing to be written down any more', () => r.users().find((u) => u.id === 'ana').held === undefined);
});
test('a lost phone whose space is awake: its link is never held, and nor is that of an account opened again with nobody to put out', async (t) => {
  const { r, back, as } = await lostAsleep(t);
  let ever = false; const eye = setInterval(() => { try { ever ||= held(r); } catch {} }, 5); t.after(() => clearInterval(eye));
  await back();
  await r.until('the phone to be out', () => r.gate().ana.phones.length === 0);
  assert.equal((await as('deactivate')).status, 200); assert.equal((await as('reactivate')).status, 200);
  await new Promise((x) => setTimeout(x, 300));
  assert.equal(ever, false);
});
test('a link that was to be opened again when the server stopped is opened when it is back', async (t) => {
  const { r, back } = await lostAsleep(t);
  r.setGate('ana', { silent: true });
  await back(); await r.until('the relay to be told', () => held(r));
  await r.shutDoor(); r.setGate('ana', { silent: false });
  await r.until('the phone to be out', () => r.gate().ana.phones.length === 0);
  assert.equal(held(r), true);
  r.child.kill('SIGTERM'); await new Promise((x) => r.child.once('exit', x));
  const again = await rig(t, { root: r.base });
  await again.until('the link to be open', () => !held(again));
});
test('what a row leaves is taken away backwards, and one step that fails keeps no other from running', async () => {
  const hooks = [], did = [], t = { after: (f) => hooks.push(f) };
  atEnd(t, () => did.push('folder')); atEnd(t, () => { did.push('server'); throw new Error('no'); }); atEnd(t, () => did.push('door'));
  assert.equal(hooks.length, 1);
  await assert.rejects(hooks[0](), /^Error: no$/);
  assert.deepEqual(did, ['door', 'server', 'folder']);
});
test('a new phone with a code from Settings: what the old one let in goes with it, but for the browser that asked', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'p1'); await r.until('the phone', () => r.claims()[0].paired);
  const mine = await door(r, await asked(r, a)), other = await door(r, await asked(r, a)), link = await asked(r, a);
  await r.start({ code: (await r.call('POST', '/api/me/app-code', {}, mine.login)).body.code, claim: b });
  r.pair('ana', 'p2'); await r.until('the second phone', () => r.claims().some((c) => c.phone === 'p2'));
  assert.equal((await look(r, link)).status, 404);
  assert.deepEqual([(await r.call('GET', '/api/me/space', undefined, other.login)).status, (await r.signIn(other.auth)).status], [401, 401]);
  const s = await r.signIn(mine.auth);
  assert.deepEqual([(await r.call('GET', '/api/me/space', undefined, mine.login)).status, s.status], [200, 200], 'the browser that asked');
});
test('a link that failed in the browser leaves its row in the log with a name in it, until its person goes', async (t) => {
  const r = await rig(t, { env: { GFW_HOSTED: '1' } }), a = claimOf();
  await r.start({ code: await r.code(), name: 'Zoila', claim: a });
  r.pair(r.users()[0].id, 'p1');
  const l = await look(r, await asked(r, a)), made = await r.call('POST', '/api/code/options', { ticket: l.body.ticket });
  const bad = await r.call('POST', '/api/code/finish', { ticket: l.body.ticket, credential: authenticator().create(made.body.options, { origin: 'https://elsewhere.example' }) });
  assert.equal(bad.status, 400, bad.text);
  assert.ok(r.activity().some((x) => x.result === 'refused' && x.subject === 'Zoila'), 'the row is there');
  assert.equal((await r.app('delete', { claim: a, confirm: true })).body.state, 'deleted');
  assert.doesNotMatch(JSON.stringify(r.activity()), /Zoila/);
});
test('a link for a browser lets no phone in, and a code for the app opens no browser', async (t) => {
  const r = await rig(t), a = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'p1');
  const link = await asked(r, a);                       // at once: the server looks for itself whether it paired
  const no = await r.app('start', { code: link, claim: claimOf() });
  assert.deepEqual([no.status, no.body.why, r.claims().length], [404, 'code', 1]);
  const web = await door(r, link);
  const app = (await r.call('POST', '/api/me/app-code', {}, web.login)).body.code;
  assert.equal((await look(r, app)).status, 404);
  assert.equal((await r.start({ code: app, claim: claimOf() })).status, 200, 'neither try cost it anything');
});

test('a space deleted before it ever joined leaves no invite behind, which says its number', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), code = await r.code('--people', '2');
  for (const id of ['ana', 'ben']) r.setGate(id, { refuse: 502 });
  // Each call takes the next step: the space, and then its invite.
  await r.until('an invite for each', async () => {
    await r.app('start', { code, name: 'Ana', claim: a }); await r.app('start', { code, name: 'Ben', claim: b });
    return ['space-ana', 'space-ben'].every((l) => r.relayDb().invites.some((i) => i.label === l));
  });
  assert.equal((await r.app('delete', { claim: a, confirm: true })).body.state, 'deleted');
  await r.until('it to go', () => !r.relayDb().invites.some((i) => i.label === 'space-ana'));
  assert.ok(r.relayDb().invites.some((i) => i.label === 'space-ben'), 'and nobody else\'s');
});

test('a space that calls itself another machine takes nothing off the relay but its own', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), code = await r.code('--people', '2'), own = 'n'.repeat(22);
  RS.updateDb(r.relay, (db) => { db.machines[own] = { pub: 'y'.repeat(43), label: 'laptop' }; });
  await r.start({ code, name: 'Ana', claim: a }); await r.start({ code, name: 'Ben', claim: b });
  const real = r.gate().ben.machine;
  const hers = r.gate().ana.machine;
  RS.updateDb(r.relay, (db) => { db.machines[real] = { pub: 'z'.repeat(43), label: 'space-ben' }; db.machines[hers] = { pub: 'w'.repeat(43), label: 'space-ana' }; });
  // The gate is inside Ana's own container: she can make it say anything.
  r.setGate('ana', { machine: own });
  await r.app('state', { claim: a });
  await r.until('the lie to be written down', () => r.users().find((u) => u.id === 'ana').machine === own);
  assert.equal((await r.app('delete', { claim: a, confirm: true })).body.state, 'deleted');
  assert.equal((await r.app('delete', { claim: b, confirm: true })).body.state, 'deleted');
  await r.until('Ben\'s to go', () => !r.relayDb().machines[real]);
  assert.equal(r.relayDb().machines[hers], undefined, 'and hers, whatever it said');
  assert.deepEqual(Object.keys(r.relayDb().machines), [own], 'the computer is still there');
  await r.until('nothing to be left to try', () => fs.readFileSync(path.join(r.dir, 'relay-left.json'), 'utf8').replace(/\s/g, '') === '[]');
});

test('a phone the person paired themselves stays when the app moves to a new one, and goes when one was lost', async (t) => {
  const r = await rig(t), a = claimOf(), b = claimOf(), c = claimOf(), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: a });
  r.pair('ana', 'p1'); await r.until('the phone', () => r.claims()[0].paired);
  r.pair('ana', 'tablet');                             // from inside her space, with no claim of ours
  const web = await door(r, (await r.app('browser', { claim: a })).body.url.split('#')[1]);
  await r.start({ code: (await r.call('POST', '/api/me/app-code', {}, web.login)).body.code, claim: b });
  r.pair('ana', 'p2'); await r.until('the first to be out', () => (r.gate().ana.out || []).includes('p1'));
  assert.deepEqual(r.gate().ana.phones.map((p) => p.id), ['tablet', 'p2']);
  // The owner's code, for a lost one: whoever has it may have paired the tablet.
  await r.start({ code: (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code, claim: c });
  r.pair('ana', 'p3'); await r.until('everything else to be out', () => r.gate().ana.phones.map((p) => p.id).join() === 'p3');
  assert.deepEqual([...r.gate().ana.out].sort(), ['p1', 'p2', 'tablet']);
});

test('a code for one person lets in nobody else, and none once their account is closed', async (t) => {
  const r = await rig(t), boss = await r.firstAdmin('boss');
  await r.start({ code: await r.code(), name: 'Ana', claim: claimOf() });
  const c = (await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).body.code;
  await r.call('POST', '/api/admin/people/deactivate', { id: 'ana' }, boss.login);
  const no = await r.app('start', { code: c, name: 'Eve', claim: claimOf() });
  assert.deepEqual([no.status, no.body.why], [410, 'off']);
  assert.equal((await r.call('POST', '/api/admin/codes', { person: 'ana', days: 7 }, boss.login)).status, 409);
  assert.equal((await r.call('POST', '/api/admin/codes', { person: 'nobody', days: 7 }, boss.login)).status, 404);
  assert.equal(r.users().length, 2);
  assert.equal((await r.call('POST', '/api/admin/people/reactivate', { id: 'ana' }, boss.login)).status, 200);
  assert.equal((await r.start({ code: c, claim: claimOf() })).status, 200, 'the refusal did not cost the code');
});

test('the mark of a deleted account is kept 30 days, and no longer', async () => {
  const dir = fs.mkdtempSync('/tmp/gfw-marks-'), day = 24 * 3600, now = 1e9;
  fs.writeFileSync(path.join(dir, 'claims.json'), JSON.stringify({ claims: [{ hash: 'a', gone: now - 31 * day }, { hash: 'b', gone: now - 29 * day }] }));
  await createAppDoor({ dir, now: () => now, relay: {}, store: { find: () => null } }).sweep();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'claims.json'), 'utf8')).claims.map((c) => c.hash), ['b']);
  fs.rmSync(dir, { recursive: true });
});

test('an admin deletes somebody: their phone hears that it is gone', async (t) => {
  const r = await rig(t), boss = await r.firstAdmin('boss'), claim = claimOf();
  await r.start({ code: await r.code(), name: 'Ana', claim });
  assert.equal((await r.call('POST', '/api/admin/people/delete', { id: 'ana', name: 'Ana' }, boss.login)).status, 200);
  assert.equal((await r.app('state', { claim })).body.state, 'gone');
  assert.equal(r.claims().some((c) => c.user), false);
});

test('a server without the relay\'s door has none of this', async (t) => {
  const s = await spacesServer(t);
  for (const verb of ['start', 'state', 'browser', 'delete']) assert.equal((await s.call('POST', `/api/app/${verb}`, { v: 1, claim: claimOf() })).status, 401);
  const boss = await s.firstAdmin('boss');
  assert.equal((await s.call('POST', '/api/me/app-code', {}, boss.login)).status, 404);
});

test('the code, the claim and the link are in no file, no log and no audit row', async (t) => {
  const r = await rig(t), claim = claimOf(), code = await r.code();
  const { body } = await r.start({ code, name: 'Ana', claim });
  await r.app('state', { claim });
  r.pair('ana', 'p1'); await r.until('the phone', () => r.claims()[0].paired);
  const join = r.gate().ana.joinedWith, secrets = [code, code.replace('-', ''), claim, body.link, join, parseJoinCode(join).invite];
  for (const [f, bytes] of [...filesUnder(r.data), ...filesUnder(r.relay), ['the server\'s output', Buffer.from(r.log())]])
    for (const x of secrets) assert.equal(bytes.includes(x), false, `${f} holds ${x.slice(0, 12)}…`);
});

test('the relay\'s door: no token, no answer; it makes an invite, takes a machine off, and does nothing else', async (t) => {
  const r = await rig(t), sock = path.join(r.base, 'd.sock');
  const ask = (method, p, body, token = TOKEN) => new Promise((ok, no) => {
    const q = http.request({ socketPath: sock, method, path: p, headers: token ? { Authorization: `Bearer ${token}` } : {} }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => ok([res.statusCode, JSON.parse(s)])); });
    q.on('error', no); q.end(method === 'GET' ? undefined : JSON.stringify(body));
  });
  for (const tok of ['', 'cd'.repeat(32), 'ab']) assert.equal((await ask('POST', '/v1/invite', { label: 'x' }, tok))[0], 401);
  for (const [m, p] of [['GET', '/v1/invite'], ['POST', '/v1/list'], ['GET', '/'], ['POST', '/v1/caps']]) assert.equal((await ask(m, p, {}))[0], 404, `${m} ${p}`);
  assert.equal((await ask('POST', '/v1/invite', { label: '../x' }))[0], 400);
  // A computer that joined from its own screen is on the same relay: no invite may take a name like
  // its own, and none of these is a space's.
  for (const label of ['laptop', 'space', 'space-', 'Space-ana', 'my space-ana', 'space-ana laptop']) assert.equal((await ask('POST', '/v1/invite', { label }))[0], 400, label);
  assert.deepEqual(r.relayDb().invites, []);
  const [st, b] = await ask('POST', '/v1/invite', { label: 'space-ana' });
  assert.equal(st, 200); assert.equal(parseJoinCode(b.code).client, 'https://connect.acme.example');
  const [mine, ben, own] = ['m', 'b', 'n'].map((x) => x.repeat(22));
  RS.updateDb(r.relay, (db) => { db.machines[mine] = { pub: 'x'.repeat(43), label: 'space-ana' }; db.machines[ben] = { pub: 'z'.repeat(43), label: 'space-ben' }; db.machines[own] = { pub: 'y'.repeat(43), label: 'laptop' }; });
  for (const label of [undefined, 'laptop', '', '*']) assert.equal((await ask('POST', '/v1/remove', { machine: own, label }))[0], 400);
  assert.equal(Object.keys(r.relayDb().machines).length, 3);
  assert.equal((await ask('POST', '/v1/invite', { label: 'space-ben' }))[0], 200);
  assert.deepEqual(await ask('POST', '/v1/remove', { label: 'space-ana' }), [200, { ok: true }]);
  assert.deepEqual(r.relayDb().invites.map((i) => i.label), ['space-ben'], 'nor the invite it came by');
  assert.deepEqual(await ask('POST', '/v1/remove', { label: 'space-ana' }), [200, { ok: true }]);
  assert.deepEqual(Object.keys(r.relayDb().machines), [ben, own]);
  // Held and let go by the label, which is this server's word and not the space's.
  const is = () => Object.values(r.relayDb().machines).map((x) => [!!x.held, !!x.disabled]);
  assert.deepEqual(await ask('POST', '/v1/hold', { label: 'space-ben' }), [200, { ok: true }]);
  assert.deepEqual(is(), [[true, false], [false, false]]);
  for (const label of ['laptop', '', undefined]) assert.equal((await ask('POST', '/v1/hold', { label }))[0], 400);
  RS.updateDb(r.relay, (db) => { db.machines[ben].disabled = '2026-01-01T00:00:00.000Z'; });
  assert.deepEqual(await ask('POST', '/v1/open', { label: 'space-ben' }), [200, { ok: true }]);
  assert.deepEqual(is(), [[false, true], [false, false]], 'what the admin of the relay refused stays refused');
  assert.deepEqual(await ask('POST', '/v1/hold', { label: 'space-nobody' }), [200, { ok: true }]);
});
