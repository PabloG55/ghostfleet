// Codes that let people in (server/codes.mjs, and its routes in server/people.mjs): what a code is,
// what is kept of it, who gets in with it and who does not, and what a refusal says to whom. The
// HTTP rows run the real server process, REAL mode, with the provisioner faked and recording.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { seated, spacesServer, filesUnder } from './helpers/spaces-rig.mjs';
import { authenticator } from './helpers/webauthn-soft.mjs';
import { KEPT, PER_ADDRESS, FOR_EVERYBODY, WINDOW, newCode, placeOf, createCode, createCodes, readCodes, stateOf, turnOff, dropOld } from '../server/codes.mjs';
import { LETTERS, CODE_LENGTH, grouped, typedCode, oddOne } from '../shared/code.js';

const ORIGIN = 'https://ghosts.acme.example';
const DAY = 86400;
const scratch = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gfw-codes-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

const make = async (s, admin, over = {}) => {
  const r = await s.call('POST', '/api/admin/codes', { label: 'Sam', people: 1, days: 7, ...over }, admin);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const look = (s, code, headers) => s.call('POST', '/api/code/look', { code }, '', headers);
// The door's three requests, answered by a software authenticator, up to the last one.
async function upTo(s, code, name, auth = authenticator()) {
  const l = await look(s, code);
  if (l.status !== 200) return { refused: l };
  const o = await s.call('POST', '/api/code/options', { ticket: l.body.ticket, name });
  if (o.status !== 200) return { refused: o };
  return { auth, body: { ticket: l.body.ticket, name, credential: auth.create(o.body.options, { origin: ORIGIN }) } };
}
async function enter(s, code, name, auth) {
  const u = await upTo(s, code, name, auth);
  if (u.refused) return u.refused;
  const r = await s.call('POST', '/api/code/finish', u.body);
  return { ...r, auth: u.auth, login: r.cookie?.split(';')[0] || null };
}
const users = (s) => { const v = JSON.parse(fs.readFileSync(path.join(s.dir, 'users.json'), 'utf8')); return (Array.isArray(v) ? v : v.users).map(u => u.id); };
const codesFile = (s) => JSON.parse(fs.readFileSync(path.join(s.dir, 'codes.json'), 'utf8'));
const adminCodes = async (s, admin) => (await s.call('GET', '/api/admin/people', undefined, admin)).body;

test('a code: ten characters none of which can be taken for another, read however it was typed', () => {
  for (const c of '0O1ILZ2S5B8UAE') assert.ok(!LETTERS.includes(c), `${c} looks or sounds like another, or makes words`);
  assert.equal(new Set(LETTERS).size, 22);
  const seen = new Set(Array.from({ length: 500 }, newCode));
  assert.equal(seen.size, 500);
  for (const c of seen) assert.match(c, new RegExp(`^[${LETTERS}]{${CODE_LENGTH}}$`));
  assert.equal(grouped('GP7CXWRDR4'), 'GP7CX-WRDR4');
  for (const said of ['GP7CX-WRDR4', 'gp7cxwrdr4', ' gp7cx wrdr4 ', 'Gp7Cx–WrDr4', 'g p 7 c x w r d r 4', 'GP7CX\nWRDR4']) assert.equal(typedCode(said), 'GP7CXWRDR4', JSON.stringify(said));
  for (const not of ['', null, undefined, {}, 'GP7CXWRDR', 'GP7CXWRDR44', 'GP7CX-WRDRO', 'x'.repeat(5000)]) assert.equal(typedCode(not), '', String(not).slice(0, 20));
  assert.deepEqual([oddOne('gp7cx-wrdr0'), oddOne('gp7cx-wrdr4')], ['0', ''], 'the page can say which letter is wrong');
});

test('a code made in Administration lets its person in, and the second one is refused', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin, { label: 'Sam from the gym' });
  assert.match(c.code, new RegExp(`^[${LETTERS}]{5}-[${LETTERS}]{5}$`));
  assert.equal(c.link, `${ORIGIN}/code#${c.code}`, 'after the #, which no server receives');
  const l = await look(s, c.code.toLowerCase().replace('-', ' '));
  assert.deepEqual([l.status, l.body.until], [200, c.made.expires]);
  assert.deepEqual(Object.keys(l.body).sort(), ['ok', 'ticket', 'until'], 'and nothing about whose it is or its label');

  const sam = await enter(s, c.code, 'Sam Rivera');
  assert.equal(sam.status, 200, sam.text);
  assert.deepEqual([sam.body.user.id, sam.body.user.role], ['sam-rivera', 'member'], 'a code never makes an admin');
  assert.deepEqual(s.spaces().filter(x => x.id === 'sam-rivera').map(x => x.op), ['create']);
  assert.equal((await s.call('GET', '/api/me', undefined, sam.login)).status, 200);
  assert.equal((await s.signIn(sam.auth)).status, 200, 'and the passkey signs in afterwards');

  const twice = await enter(s, c.code, 'toolbox');
  assert.deepEqual([twice.status, twice.body.why], [409, 'used']);
  assert.match(twice.body.text, /already come in.*sign in/s);
  assert.deepEqual(users(s), ['admin', 'sam-rivera']);
  const row = (await adminCodes(s, admin)).codes[0];
  assert.deepEqual([row.label, row.used, row.max, row.state, row.people], ['Sam from the gym', 1, 1, 'used', ['Sam Rivera']]);
});

test('a code for several people lets in that many', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin, { people: 2 });
  assert.equal((await enter(s, c.code, 'Sam Rivera')).status, 200);
  assert.equal((await enter(s, c.code, 'toolbox')).status, 200);
  assert.equal((await enter(s, c.code, 'scratch')).body.why, 'used');
  assert.deepEqual((await adminCodes(s, admin)).codes[0].people, ['Sam Rivera', 'toolbox']);
});

test('only a slow hash is kept: the code is in no file, no log and no list', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin);
  await enter(s, c.code, 'Sam Rivera');
  const bare = c.code.replace('-', '');
  for (const [f, bytes] of filesUnder(s.root)) for (const form of [bare, c.code, bare.toLowerCase()]) assert.ok(!bytes.includes(form), `the code is in ${f}`);
  assert.ok(!s.log().includes(bare) && !s.log().includes(c.code), 'the code is in what the server printed');
  const list = (await s.call('GET', '/api/admin/people', undefined, admin)).text;
  assert.ok(!list.includes(bare) && !list.includes(c.code) && !list.includes(codesFile(s).codes[0].hash), 'the list carries the code or its hash');
  // Not a hash a copy of the file would give the code up to: none of the fast ones, of any spelling.
  const { hash, id } = codesFile(s).codes[0], salt = codesFile(s).salt;
  for (const algo of ['md5', 'sha1', 'sha256', 'sha512']) for (const x of [bare, c.code]) for (const y of [x, salt + x, x + salt, Buffer.concat([Buffer.from(salt, 'hex'), Buffer.from(x)])])
    assert.ok(!crypto.createHash(algo).update(y).digest('hex').startsWith(hash), `a plain ${algo}`);
  assert.equal(hash, crypto.scryptSync(bare, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex'));
  assert.equal(fs.statSync(path.join(s.dir, 'codes.json')).mode & 0o777, 0o600);
  assert.ok(s.activity().some(r => r.verb === 'code' && r.subject === 'Sam') && s.activity().some(r => r.verb === 'join' && /with the code/.test(r.output)), 'the log says who came by which code');
  assert.ok(id);
});

test('a refusal says which it was only to somebody who typed a real code, and creates nothing', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const off = await make(s, admin, { label: 'off' }), old = await make(s, admin, { label: 'old', days: 1 }), good = await make(s, admin, { label: 'good', days: 30 });
  assert.equal((await s.call('POST', '/api/admin/codes/off', { id: off.made.id }, admin)).status, 200);
  s.advance((DAY + 60) * 1000);
  const never = await look(s, 'CDFGHJKMNP'), odd = await look(s, 'not a code');
  assert.deepEqual([never.status, never.body.why, odd.status, odd.body.why], [404, 'code', 404, 'code']);
  assert.equal(never.body.text, odd.body.text, 'one answer for every code that is not one');
  const refusedOff = await look(s, off.code), refusedOld = await look(s, old.code);
  assert.deepEqual([refusedOff.status, refusedOff.body.why, refusedOld.status, refusedOld.body.why], [410, 'off', 410, 'expired']);
  assert.equal(refusedOld.body.until, old.made.expires, 'the day it ran out, for the page to say in the person\'s own time zone');
  for (const r of [never, refusedOff, refusedOld]) assert.ok(!r.body.ticket && /ask/i.test(r.body.text), 'no way on, and what to do next');
  assert.equal((await look(s, good.code)).status, 200, 'the good one beside them still works');
  assert.deepEqual(users(s), ['admin']);
  assert.equal((await s.call('POST', '/api/code/look', { code: off.code }, '', { 'X-GFW-Lang': 'es' })).body.text, 'Este código ya no está activo. Pídele uno nuevo a quien te lo dio.');
});

test('two people finishing on the last place at the same moment: one gets in', async (t) => {
  const s = await seated(t, { env: { TEST_SPACES_YIELD_MS: '150' } });
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin);
  const both = [await upTo(s, c.code, 'Sam Rivera'), await upTo(s, c.code, 'toolbox')];
  const rs = await Promise.all(both.map(u => s.call('POST', '/api/code/finish', u.body)));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409], rs.map(r => `${r.status} ${r.text}`).join(' | '));
  assert.equal(rs.find(r => r.status === 409).body.why, 'used');
  assert.equal(users(s).length, 2, `one place let in ${users(s).length - 1}`);
  assert.equal(codesFile(s).codes[0].used.length, 1);
  assert.equal(s.spaces().filter(x => x.op === 'create').length, 2, 'the admin\'s space and one more');
});

test('a full server spends no code, says so, and lets the person in once there is room', async (t) => {
  const s = await seated(t, { env: { GFW_MAX_PEOPLE: '2' } });
  const admin = (await s.firstAdmin()).login;                       // 1 of 2
  const c = await make(s, admin, { people: 5 });
  assert.deepEqual(c.room, { max: 2, used: 1, left: 1 });
  const late = await upTo(s, c.code, 'toolbox');                     // at the last step while there is room…
  assert.equal((await enter(s, c.code, 'Sam Rivera')).status, 200);  // …which somebody else takes
  const no = await s.call('POST', '/api/code/finish', late.body);
  assert.deepEqual([no.status, no.body.why, no.body.until], [503, 'full', c.made.expires], no.text);
  assert.match(no.body.text, /not used up/);
  assert.equal((await look(s, c.code)).body.why, 'full', 'told at the first step, not after a passkey');
  assert.equal(codesFile(s).codes[0].used.length, 1, 'the refused one took no place');
  assert.deepEqual(users(s), ['admin', 'sam-rivera']);
  assert.deepEqual((await adminCodes(s, admin)).room, { max: 2, used: 2, left: 0 });
  // The invite of a named person and a return from deactivation meet the same wall.
  const inv = await s.invite(admin, 'scratch');
  assert.equal(inv.status, 409, inv.text);
  assert.match(inv.body.text, /room for 2 people/);
  assert.equal((await s.call('POST', '/api/admin/people/deactivate', { id: 'sam-rivera' }, admin)).status, 200);
  assert.equal((await enter(s, c.code, 'toolbox')).status, 200, 'room again, and the same code works');
  assert.equal((await s.call('POST', '/api/admin/people/reactivate', { id: 'sam-rivera' }, admin)).status, 409);
});

test('two codes racing for the server\'s last place: one person, and the other code is not spent', async (t) => {
  const s = await seated(t, { env: { GFW_MAX_PEOPLE: '2', TEST_SPACES_YIELD_MS: '150' } });
  const admin = (await s.firstAdmin()).login;
  const a = await make(s, admin, { label: 'a' }), b = await make(s, admin, { label: 'b' });
  const both = [await upTo(s, a.code, 'Sam Rivera'), await upTo(s, b.code, 'toolbox')];
  const rs = await Promise.all(both.map(u => s.call('POST', '/api/code/finish', u.body)));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 503], rs.map(r => `${r.status} ${r.text}`).join(' | '));
  assert.equal(rs.find(r => r.status === 503).body.why, 'full');
  assert.equal(users(s).length, 2);
  assert.equal(codesFile(s).codes.reduce((n, c) => n + c.used.length, 0), 1, 'a refused person spent a code');
});

test('an invite opened on a server that filled up meanwhile: refused, not spent, and in words for its person', async (t) => {
  const s = await seated(t, { env: { GFW_MAX_PEOPLE: '2' } });
  const admin = (await s.firstAdmin()).login;
  const inv = await s.invite(admin, 'toolbox');
  assert.equal((await enter(s, (await make(s, admin)).code, 'Sam Rivera')).status, 200);
  const no = await s.join(inv.token, 'toolbox');
  assert.equal(no.status, 409, no.text);
  assert.match(no.body.text, /not used up: tell whoever invited you/);
  assert.equal((await adminCodes(s, admin)).invites.length, 1);
});

test('no seat left in the license is "no room" to a stranger, never the license\'s own words', async (t) => {
  const s = await spacesServer(t);                                   // no key: 2 are free
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin, { people: 5 });
  assert.equal((await enter(s, c.code, 'Sam Rivera')).status, 200);
  const no = await look(s, c.code);
  assert.deepEqual([no.status, no.body.why], [503, 'full']);
  assert.ok(!/licen|seat|Administration|key/i.test(no.text), no.text);
  assert.equal(codesFile(s).codes[0].used.length, 1);
});

test('a setting that is not a number of people stops the server, rather than being no limit', async (t) => {
  await assert.rejects(spacesServer(t, { env: { GFW_MAX_PEOPLE: 'ten' } }), /GFW_MAX_PEOPLE/);
});

test('wrong codes: ten from one address, sixty from everybody, and the other doors stay open', async (t) => {
  const s = await seated(t, { env: { GFW_TRUST_PROXY: '1' } });
  const first = await s.firstAdmin(), admin = first.login;
  const c = await make(s, admin, { people: 5 });
  const from = (ip) => ({ 'X-Forwarded-For': ip });
  const guess = (ip) => look(s, newCode(), from(ip));
  // All at once: counted before they are checked, or every one of them finds the count at zero.
  const burst = await Promise.all(Array.from({ length: PER_ADDRESS + 6 }, () => guess('203.0.113.7')));
  assert.deepEqual(burst.map(r => r.status).sort(), [...Array(PER_ADDRESS).fill(404), ...Array(6).fill(429)]);
  const shut = await look(s, c.code, from('203.0.113.7'));
  assert.deepEqual([shut.status, shut.body.why, shut.body.everybody], [429, 'limited', undefined], 'the right code too: telling them apart would be the guess');
  assert.ok(shut.body.wait > 0 && shut.body.wait <= WINDOW);
  assert.equal((await look(s, c.code, from('203.0.113.8'))).status, 200, 'another address is not shut out');
  // A right code is not a guess, however often it is typed.
  for (let i = 0; i < PER_ADDRESS + 5; i++) assert.equal((await look(s, c.code, from('203.0.113.9'))).status, 200);
  // Somebody on their way in before the door shuts for everybody goes on.
  const inside = await upTo(s, c.code, 'Sam Rivera');
  for (let n = PER_ADDRESS, i = 0; n < FOR_EVERYBODY; n++, i++) assert.equal((await guess(`198.51.100.${1 + Math.floor(i / 5)}`)).status, 404, `guess ${n + 1}`);
  const all = await look(s, c.code, from('192.0.2.1'));
  assert.deepEqual([all.status, all.body.why, all.body.everybody], [429, 'limited', true]);
  assert.equal(s.activity().filter(r => r.verb === 'code_limit').length, 1, 'said once and not once for each');
  assert.equal((await s.call('POST', '/api/code/finish', inside.body)).status, 200, 'a ticket is not a guess');
  assert.equal((await s.signIn(first.auth)).status, 200, 'signing in is another door');
  assert.equal((await s.invite(admin, 'toolbox')).status, 200);
  s.advance((WINDOW + 1) * 1000);
  assert.equal((await look(s, c.code, from('203.0.113.7'))).status, 200, 'and it opens again by itself');
});

test('an address is a whole /64 of IPv6: one phone cannot be ten thousand', async (t) => {
  assert.equal(placeOf('2001:db8:1:2:3:4:5:6'), placeOf('2001:db8:1:2::9'));
  assert.equal(placeOf('2001:0db8:0001:0002::1'), placeOf('2001:db8:1:2:ffff::1'));
  assert.notEqual(placeOf('2001:db8:1:2::1'), placeOf('2001:db8:1:3::1'));
  assert.equal(placeOf('::ffff:203.0.113.7'), '203.0.113.7');
  assert.notEqual(placeOf('203.0.113.7'), placeOf('203.0.113.8'));
  const codes = createCodes({ dir: scratch(t), now: () => 1000 });
  for (let i = 0; i < PER_ADDRESS; i++) assert.equal((await codes.find(newCode(), `2001:db8:1:2::${i + 1}`)).why, 'code');
  assert.equal((await codes.find(newCode(), '2001:db8:1:2:aaaa::1')).why, 'limited');
  assert.equal((await codes.find(newCode(), '2001:db8:1:3::1')).why, 'code');
});

test('a ticket opens the code it was given for and ends with it, or after half an hour', async (t) => {
  const dir = scratch(t); let now = 1000;
  const codes = createCodes({ dir, now: () => now });
  const { code, row } = await createCode(dir, { label: 'Sam', people: 2, now });
  const k = codes.ticketFor((await codes.find(code, '203.0.113.7')).row);
  assert.equal(codes.byTicket(k).row.id, row.id);
  for (const bad of [undefined, null, '', k.slice(1), code, {}, '__proto__']) assert.equal(codes.byTicket(bad).why, 'again', String(bad));
  now += 30 * 60 + 1;
  assert.equal(codes.byTicket(k).why, 'again');
  const k2 = codes.ticketFor((await codes.find(code, '203.0.113.7')).row);
  turnOff(dir, row.id, now);
  assert.equal(codes.byTicket(k2).why, 'off', 'turned off while somebody was making their passkey');
  assert.equal(codes.spend(row.id, 'sam'), false);
  assert.equal(readCodes(dir).codes[0].used.length, 0);
});

test('what an admin asks for is checked, and nobody else can ask', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const ask = (b, who = admin) => s.call('POST', '/api/admin/codes', { label: 'Sam', people: 1, days: 7, ...b }, who);
  for (const [b, says] of [[{ label: '  ' }, /who the code is for/], [{ people: 0 }, /1 to 100/], [{ people: 101 }, /1 to 100/], [{ people: '3' }, /1 to 100/], [{ people: 1.5 }, /1 to 100/], [{ days: 0 }, /1 to 90/], [{ days: 91 }, /1 to 90/]]) {
    const r = await ask(b);
    assert.equal(r.status, 400, JSON.stringify(b)); assert.match(r.body.text, says);
  }
  assert.ok(!fs.existsSync(path.join(s.dir, 'codes.json')), 'a refused one leaves nothing');
  const bare = await s.call('POST', '/api/admin/codes', { label: 'Sam' }, admin);
  assert.deepEqual([bare.body.made.max, bare.body.made.expires - bare.body.made.created], [1, 7 * DAY], 'one person and seven days unless said');
  const sam = (await enter(s, bare.body.code, 'Sam Rivera')).login;
  assert.equal((await ask({}, sam)).status, 404, 'a member finds no such page');
  assert.equal((await s.call('POST', '/api/admin/codes/off', { id: bare.body.made.id }, sam)).status, 404);
  assert.equal((await ask({}, '')).status, 401);
  assert.equal((await s.call('POST', '/api/admin/codes/off', { id: 'nope' }, admin)).status, 404);
});

test('turned off: nobody else gets in, and whoever came in stays', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin, { people: 5 });
  const sam = await enter(s, c.code, 'Sam Rivera');
  assert.equal((await s.call('POST', '/api/admin/codes/off', { id: c.made.id }, admin)).status, 200);
  assert.equal((await enter(s, c.code, 'toolbox')).body.why, 'off');
  assert.equal((await s.call('GET', '/api/me', undefined, sam.login)).status, 200);
  const row = (await adminCodes(s, admin)).codes[0];
  assert.deepEqual([row.state, row.people], ['off', ['Sam Rivera']]);
});

test('a deleted person leaves the list, and their place stays spent', async (t) => {
  const s = await seated(t);
  const admin = (await s.firstAdmin()).login;
  const c = await make(s, admin);
  await enter(s, c.code, 'Sam Rivera');
  assert.equal((await s.call('POST', '/api/admin/people/delete', { id: 'sam-rivera', name: 'Sam Rivera' }, admin)).status, 200);
  assert.ok(!fs.readFileSync(path.join(s.dir, 'codes.json'), 'utf8').includes('sam-rivera'), 'their id is still beside the code');
  const row = (await adminCodes(s, admin)).codes[0];
  assert.deepEqual([row.used, row.people, row.state], [1, [], 'used']);
  assert.equal((await enter(s, c.code, 'Sam Rivera')).body.why, 'used');
});

test('the console makes a code for the first time, lists it and turns it off', async (t) => {
  const s = await seated(t);
  const r = await s.cli('make-code', 'Sam', 'from', 'the', 'gym', '--people', '2', '--days=3');
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.match(lines[0], /^code "Sam from the gym", for 2 people, until \d{4}-\d\d-\d\d:$/);
  assert.equal(lines[2], `${ORIGIN}/code#${lines[1]}`);
  // The server that was already running takes it, with nobody signed up yet.
  const sam = await enter(s, lines[1], 'Sam Rivera');
  assert.deepEqual([sam.status, sam.body.user?.role], [200, 'member'], sam.text);
  const list = await s.cli('codes');
  const [id, state, used] = list.stdout.trim().split('\t');
  assert.deepEqual([state, used], ['open', '1 of 2']);
  assert.ok(!list.stdout.includes(lines[1]));
  assert.equal((await s.cli('code-off', id)).code, 0);
  assert.equal((await enter(s, lines[1], 'toolbox')).body.why, 'off');
  for (const [args, says] of [[['make-code', 'Sam', '--people', '0'], /1 to 100/], [['make-code', 'Sam', '--people'], /1 to 100/], [['make-code', 'Sam', '--days', 'many'], /1 to 90/], [['code-off', 'nope'], /no code with the id/],
    [['make-code', 'Sam', { GFW_PUBLIC_ORIGIN: '' }], /GFW_PUBLIC_ORIGIN/]]) {
    const no = await s.cli(...args);
    assert.notEqual(no.code, 0, args.join(' ')); assert.match(no.stderr, says);
  }
  assert.equal(codesFile(s).codes.length, 1, 'a refused one was written');
});

test('the console makes a code for somebody who is here already: a lost phone', async (t) => {
  const s = await seated(t);
  const one = (await s.cli('make-code', 'Sam')).stdout.trim().split('\n')[1], sam = await enter(s, one, 'Sam Rivera');
  const id = sam.body.user.id, r = await s.cli('make-code', '--for', id, '--days', '2');
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.match(lines[0], new RegExp(`^code for Sam Rivera alone \\(${id}\\), until `)); assert.match(r.stdout, /stop working/);
  const back = await enter(s, lines[1], 'Somebody Else');
  assert.deepEqual([back.status, back.body.user.id, back.body.user.name], [200, id, 'Sam Rivera'], back.text);
  assert.equal((await s.signIn(sam.auth)).status, 401, 'the passkey from before is out');
  for (const [args, says] of [[['--for', 'nobody'], /no person with the id nobody/], [['--for'], /no person with the id/], [['Sam', '--for', id], /takes no label/], [['--for', id, '--people', '2'], /no --people/]]) {
    const no = await s.cli('make-code', ...args);
    assert.notEqual(no.code, 0, args.join(' ')); assert.match(no.stderr, says);
  }
  assert.equal(codesFile(s).codes.length, 2, 'a refused one was written');
});

test('two first codes made at once are both good: the salt is one', async (t) => {
  const dir = scratch(t);
  const made = await Promise.all(['a', 'b', 'c'].map(label => createCode(dir, { label, now: 1000 })));
  assert.equal(readCodes(dir).codes.length, 3, 'one of them was written over');
  const codes = createCodes({ dir, now: () => 1000 });
  for (const m of made) assert.equal((await codes.find(m.code, '203.0.113.7')).row?.label, m.row.label, `${m.row.label} matches nothing`);
});

test('a finished code stays thirty days, for whoever types it late, and then goes', async (t) => {
  const dir = scratch(t); const now = 1_000_000;
  const mk = (label, over) => createCode(dir, { label, now, ...over });
  await mk('open', { days: 90 }); await mk('old', { days: 1 });
  const off = await mk('off', { days: 90 }), used = await mk('used', { days: 90 });
  turnOff(dir, off.row.id, now + 5);
  assert.equal(createCodes({ dir, now: () => now + 10 }).spend(used.row.id, 'sam'), true);
  assert.deepEqual(readCodes(dir).codes.map(c => stateOf(c, now + 2 * DAY)), ['open', 'expired', 'off', 'used']);
  assert.equal(dropOld(dir, now + KEPT - 10), 0, 'a day short of it, none');
  assert.equal(dropOld(dir, now + DAY + KEPT + 1), 3);
  assert.deepEqual(readCodes(dir).codes.map(c => c.label), ['open']);
});
